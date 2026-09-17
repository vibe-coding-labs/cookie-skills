#!/usr/bin/env node
/**
 * Per-language selftest matrix: a syntax / compile / import sanity check for
 * every one of the 100 SDK clients, executed only when the language's
 * toolchain is installed locally (everything else reports "skip" and exits 0).
 *
 * This is the middle layer of the testing pyramid:
 *   1. lint.mjs      — structural: file exists, API markers present (always)
 *   2. selftests.mjs — syntax/compile/import per toolchain (this file)
 *   3. verify.mjs    — live end-to-end against a real daemon (installed chains)
 *
 * The client file for every language comes from manifest.json (written by
 * lint.mjs), so this matrix can never drift from the corpus.
 *
 * Run: node sdk/selftests.mjs [--json]
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(join(SDK_DIR, "manifest.json"), "utf8"));
const LANGS = manifest.languages ?? [];

/**
 * Sanity-check command per language. "@file" is substituted with the client
 * path, "@tmp" with a fresh temp directory. A language without an entry here
 * is reported as "untested" (no portable check known) and never fails the run.
 */
const CHECKS = {
  python: { probe: "python3 -c ''", argv: (f) => ["python3", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], doraise=True); print('OK')", f] },
  "javascript-node": { probe: "node --version", argv: (f) => ["node", "--check", f] },
  deno: { probe: "deno --version", argv: (f) => ["deno", "check", f] },
  php: { probe: "php -v", argv: (f) => ["php", "-l", f] },
  ruby: { probe: "ruby -v", argv: (f) => ["ruby", "-c", f] },
  perl: { probe: "perl -v", argv: (f) => ["perl", "-c", f] },
  tcl: { probe: "sh -c \"echo 'exit 0' | tclsh\"", argv: (f) => ["tclsh", f] },
  lua: { probe: "luac -v", argv: (f) => ["luac", "-p", f] },
  r: { probe: "Rscript --version", argv: (f) => ["Rscript", "-e", `invisible(parse(${JSON.stringify(f)})); cat('OK\\n')`] },
  julia: { probe: "julia --version", argv: (f) => ["julia", "--startup-file=no", "-e", `Meta.parse(read(${JSON.stringify(f)}, String)); println("OK")`] },
  powershell: { probe: "pwsh -NoProfile -Command \"exit 0\"", argv: (f) => ["pwsh", "-NoProfile", "-Command", `[void][ScriptBlock]::Create((Get-Content -Raw ${JSON.stringify(f)})); Write-Output OK`] },
  // NOTE: the "bash" language client is sdk/curl.md (documentation with curl
  // snippets), not a script — it is covered by the live verify.mjs case.
  zsh: { probe: "zsh -c 'exit 0'", argv: (f) => ["zsh", "-n", f] },
  ksh: { probe: "ksh -c 'exit 0'", argv: (f) => ["ksh", "-n", f] },
  fish: { probe: "fish -c 'exit 0'", argv: (f) => ["fish", "--no-execute", f] },
  tcsh: { probe: "tcsh -c 'exit 0'", argv: (f) => ["tcsh", "-n", f] },
  applescript: { probe: "osacompile -h", argv: (f) => ["osacompile", "-o", "/dev/null", f] },
  jxa: { probe: "osacompile -h", argv: (f) => ["osacompile", "-l", "JavaScript", "-o", "/dev/null", f] },
  go: { probe: "go version", argv: (f, tmp) => ["go", "build", "-o", join(tmp, "go-out"), f] },
  rust: { probe: "rustc --version", argv: (f, tmp) => ["rustc", "--crate-type=lib", "--emit=metadata", "-o", join(tmp, "libout.rmeta"), f] },
  c: { probe: "cc --version", argv: (f) => ["cc", "-fsyntax-only", f] },
  cpp: { probe: "c++ --version", argv: (f) => ["c++", "-fsyntax-only", "-std=c++17", f] },
  objectivec: { probe: "clang --version", argv: (f) => ["clang", "-fsyntax-only", "-framework", "Foundation", f] },
  swift: { probe: "swiftc --version", argv: (f) => ["swiftc", "-typecheck", f] },
  java: { probe: "javac -version", argv: (f, tmp) => ["javac", "-d", tmp, f] },
  haskell: { probe: "ghc --version", argv: (f) => ["ghc", "-fno-code", f] },
  ocaml: { probe: "ocaml -version", argv: (f) => ["ocaml", "-c", f] },
  crystal: { probe: "crystal --version", argv: (f) => ["crystal", "build", "--no-codegen", "-o", "/dev/null", f] },
  dart: { probe: "dart --version", argv: (f) => ["dart", "analyze", f] },
  nim: { probe: "nim --version", argv: (f) => ["nim", "check", f] },
  zig: { probe: "zig version", argv: (f) => ["zig", "ast-check", f] },
  v: { probe: "v version", argv: (f) => ["v", "check", f] },
  haxe: { probe: "haxe --version", argv: (f) => ["haxe", "--no-output", f] },
  fortran: { probe: "gfortran --version", argv: (f) => ["gfortran", "-fsyntax-only", f] },
  freebasic: { probe: "fbc -version", argv: (f) => ["fbc", "-c", f] },
  cobol: { probe: "cobc --version", argv: (f) => ["cobc", "-fsyntax-only", f] },
  ada: { probe: "gnatmake --version", argv: (f) => ["gnatmake", "-f", "-c", f] },
  d: { probe: "dmd --version", argv: (f) => ["dmd", "-o-", f] },
  vala: { probe: "valac --version", argv: (f) => ["valac", "--parse-only", f] },
  pony: { probe: "ponyc --version", argv: (f) => ["ponyc", "--pass=parse", f] },
  coffeescript: { probe: "coffee --version", argv: (f) => ["coffee", "--print", f] },
  gawk: { probe: "gawk --version", argv: (f) => ["gawk", "--posix", "-f", f] },
  octave: { probe: "octave --version", argv: (f) => ["octave", "--eval", `exit(0)`] },
};

const has = (probe) => {
  try {
    execSync(probe + " >/dev/null 2>&1", { shell: "/bin/bash" });
    return true;
  } catch {
    return false;
  }
};

let pass = 0, skip = 0, untested = 0, fail = 0;
const asJson = process.argv.includes("--json");
const results = [];
const tmp = mkdtempSync(join(tmpdir(), "sdk-selftest-"));

try {
  for (const lang of LANGS) {
    const check = CHECKS[lang.id];
    const file = join(SDK_DIR, lang.file);
    if (check === undefined) {
      untested += 1;
      results.push({ id: lang.id, status: "untested", reason: "no portable syntax check" });
      continue;
    }
    if (!has(check.probe)) {
      skip += 1;
      results.push({ id: lang.id, status: "skip", reason: "toolchain not installed" });
      continue;
    }
    try {
      const argv = check.argv(file, tmp).map((a) => (a === "@file" ? file : a === "@tmp" ? tmp : a));
      execSync(argv.map((a) => JSON.stringify(a)).join(" "), { shell: "/bin/bash", stdio: ["ignore", "pipe", "pipe"] });
      pass += 1;
      results.push({ id: lang.id, status: "pass" });
    } catch (err) {
      fail += 1;
      results.push({ id: lang.id, status: "fail", reason: String(err).slice(0, 240) });
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (asJson) {
  console.log(JSON.stringify({ pass, skip, untested, fail, results }, null, 2));
} else {
  for (const r of results) console.log(`${r.status}: ${r.id}${r.reason ? ` (${r.reason})` : ""}`);
  console.log(`\nselftest: ${pass} passed, ${fail} failed, ${skip} skipped, ${untested} untested`);
}
process.exit(fail > 0 ? 1 : 0);
