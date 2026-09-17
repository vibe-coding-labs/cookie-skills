#!/usr/bin/env node
/**
 * SDK corpus linter for read-cookies.
 *
 * The canonical language list lives in LANGS below. The linter:
 *   1. enforces exactly 100 entries, unique ids;
 *   2. checks every file exists and contains the required API markers
 *      (both endpoints + authorization header + a token source);
 *   3. optionally regenerates manifest.json (--write).
 *
 * Run: node sdk/lint.mjs [--write]
 */
import { accessSync, constants, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SDK_DIR = dirname(fileURLToPath(import.meta.url));

const A = "native-http"; // language's own standard-library HTTP stack
const B = "curl-subprocess"; // shells out to the macOS system curl

/** The canonical 100-language list. id must match directory name. */
export const LANGS = [
  { id: "python",          name: "Python",                 file: "python/read_cookies_client.py",            transport: A, verified: true },
  { id: "javascript-node", name: "JavaScript (Node.js)",   file: "node/read-cookies-client.mjs",             transport: A, verified: true },
  { id: "deno",            name: "TypeScript (Deno)",      file: "deno/read_cookies.ts",                     transport: A, verified: false },
  { id: "go",              name: "Go",                     file: "go/readcookies.go",                        transport: A, verified: true },
  { id: "java",            name: "Java",                   file: "java/ReadCookiesClient.java",              transport: A, verified: false },
  { id: "kotlin",          name: "Kotlin",                 file: "kotlin/ReadCookiesClient.kt",              transport: A, verified: false },
  { id: "scala",           name: "Scala",                  file: "scala/ReadCookiesClient.scala",            transport: A, verified: false },
  { id: "groovy",          name: "Groovy",                 file: "groovy/ReadCookiesClient.groovy",          transport: A, verified: false },
  { id: "clojure",         name: "Clojure",                file: "clojure/read_cookies_client.clj",          transport: A, verified: false },
  { id: "csharp",          name: "C#",                     file: "csharp/ReadCookiesClient.cs",              transport: A, verified: false },
  { id: "fsharp",          name: "F#",                     file: "fsharp/ReadCookiesClient.fs",              transport: A, verified: false },
  { id: "vbnet",           name: "Visual Basic .NET",      file: "vbnet/ReadCookiesClient.vb",               transport: A, verified: false },
  { id: "swift",           name: "Swift",                  file: "swift/ReadCookiesClient.swift",            transport: A, verified: true },
  { id: "objectivec",      name: "Objective-C",            file: "objectivec/ReadCookiesClient.m",           transport: A, verified: false },
  { id: "dart",            name: "Dart",                   file: "dart/read_cookies_client.dart",            transport: A, verified: false },
  { id: "php",             name: "PHP",                    file: "php/read_cookies_client.php",              transport: A, verified: true },
  { id: "ruby",            name: "Ruby",                   file: "ruby/read_cookies_client.rb",              transport: A, verified: true },
  { id: "perl",            name: "Perl",                   file: "perl/ReadCookiesClient.pm",              transport: A, verified: true },
  { id: "powershell",      name: "PowerShell",             file: "powershell/ReadCookiesClient.ps1",         transport: A, verified: false },
  { id: "tcl",             name: "Tcl",                    file: "tcl/read_cookies_client.tcl",              transport: A, verified: true },
  { id: "erlang",          name: "Erlang",                 file: "erlang/read_cookies_client.erl",           transport: A, verified: false },
  { id: "elixir",          name: "Elixir",                 file: "elixir/read_cookies_client.exs",           transport: A, verified: false },
  { id: "racket",          name: "Racket",                 file: "racket/read-cookies-client.rkt",           transport: A, verified: false },
  { id: "guile",           name: "Guile Scheme",           file: "guile/read-cookies-client.scm",            transport: A, verified: false },
  { id: "pike",            name: "Pike",                   file: "pike/read_cookies_client.pike",            transport: A, verified: false },
  { id: "crystal",         name: "Crystal",                file: "crystal/read_cookies_client.cr",           transport: A, verified: false },
  { id: "nim",             name: "Nim",                    file: "nim/read_cookies_client.nim",              transport: A, verified: false },
  { id: "zig",             name: "Zig",                    file: "zig/read_cookies_client.zig",              transport: A, verified: false },
  { id: "v",               name: "V",                      file: "v/read_cookies_client.v",                  transport: A, verified: false },
  { id: "haxe",            name: "Haxe",                   file: "haxe/ReadCookiesClient.hx",                transport: A, verified: false },
  { id: "coffeescript",    name: "CoffeeScript",           file: "coffeescript/read-cookies-client.coffee",  transport: A, verified: false },
  { id: "clojurescript",   name: "ClojureScript",          file: "clojurescript/read_cookies_client.cljs",   transport: A, verified: false },
  { id: "hy",              name: "Hy",                     file: "hy/read_cookies_client.hy",                transport: A, verified: false },
  { id: "smalltalk-pharo", name: "Smalltalk (Pharo)",      file: "smalltalk-pharo/ReadCookiesClient.st",     transport: A, verified: false },
  { id: "matlab",          name: "MATLAB",                 file: "matlab/read_cookies_client.m",             transport: A, verified: false },
  { id: "wolfram",         name: "Wolfram Language",       file: "wolfram/read_cookies_client.wl",           transport: A, verified: false },
  { id: "sas",             name: "SAS",                    file: "sas/read_cookies_client.sas",              transport: A, verified: false },
  { id: "abap",            name: "ABAP",                   file: "abap/read_cookies_client.abap",            transport: A, verified: false },
  { id: "plsql",           name: "PL/SQL",                 file: "plsql/read_cookies_client.sql",            transport: A, verified: false },
  { id: "tsql",            name: "T-SQL",                  file: "tsql/read_cookies_client.sql",             transport: A, verified: false },
  { id: "excel-vba",       name: "Excel VBA",              file: "excel-vba/ReadCookiesClient.bas",          transport: A, verified: false },
  { id: "vb6",             name: "Visual Basic 6",         file: "vb6/ReadCookiesClient.bas",                transport: A, verified: false },
  { id: "vbscript",        name: "VBScript",               file: "vbscript/read_cookies_client.vbs",         transport: A, verified: false },
  { id: "jscript-wsh",     name: "JScript (WSH)",          file: "jscript-wsh/read_cookies_client.js",       transport: A, verified: false },
  { id: "autohotkey",      name: "AutoHotkey",             file: "autohotkey/read_cookies_client.ahk",       transport: A, verified: false },
  { id: "autoit",          name: "AutoIt",                 file: "autoit/read_cookies_client.au3",           transport: A, verified: false },
  { id: "applescript",     name: "AppleScript",            file: "applescript/read_cookies_client.applescript", transport: B, verified: false },
  { id: "jxa",             name: "JavaScript for Automation", file: "jxa/read_cookies_client.js",            transport: B, verified: false },
  { id: "nushell",         name: "Nushell",                file: "nushell/read_cookies_client.nu",           transport: A, verified: false },
  { id: "ballerina",       name: "Ballerina",              file: "ballerina/read_cookies_client.bal",        transport: A, verified: false },
  { id: "gdscript",        name: "GDScript (Godot)",       file: "gdscript/read_cookies_client.gd",          transport: A, verified: false },
  { id: "luau",            name: "Luau (Roblox)",          file: "luau/read_cookies_client.luau",            transport: A, verified: false },
  { id: "gml",             name: "GML (GameMaker)",        file: "gml/read_cookies_client.gml",              transport: A, verified: false },
  { id: "rebol",           name: "REBOL",                  file: "rebol/read_cookies_client.r",              transport: A, verified: false },
  { id: "powerquery-m",    name: "Power Query M",          file: "powerquery-m/ReadCookiesClient.m",         transport: A, verified: false },
  { id: "apex",            name: "Apex (Salesforce)",      file: "apex/ReadCookiesClient.cls",               transport: A, verified: false },
  { id: "suitescript",     name: "SuiteScript (NetSuite)", file: "suitescript/read_cookies_client.js",       transport: A, verified: false },
  { id: "4d",              name: "4D",                     file: "4d/read_cookies_client.4dm",               transport: A, verified: false },
  { id: "bash",            name: "Bash",                   file: "curl.md",                                  transport: B, verified: true },
  { id: "zsh",             name: "zsh",                    file: "zsh/read_cookies_client.zsh",              transport: B, verified: false },
  { id: "fish",            name: "fish",                   file: "fish/read_cookies_client.fish",            transport: B, verified: false },
  { id: "ksh",             name: "Korn shell",             file: "ksh/read_cookies_client.ksh",              transport: B, verified: false },
  { id: "tcsh",            name: "tcsh",                   file: "tcsh/read_cookies_client.csh",             transport: B, verified: false },
  { id: "dos-batch",       name: "Windows batch",          file: "dos-batch/read_cookies_client.bat",        transport: B, verified: false },
  { id: "xonsh",           name: "Xonsh",                  file: "xonsh/read_cookies_client.xsh",            transport: B, verified: false },
  { id: "gawk",            name: "AWK (GNU)",              file: "gawk/read_cookies_client.awk",             transport: A, verified: false },
  { id: "r",               name: "R",                      file: "r/read_cookies_client.R",                  transport: B, verified: false },
  { id: "julia",           name: "Julia",                  file: "julia/read_cookies_client.jl",             transport: A, verified: false },
  { id: "lua",             name: "Lua",                    file: "lua/read_cookies_client.lua",              transport: B, verified: false },
  { id: "raku",            name: "Raku",                   file: "raku/read_cookies_client.raku",            transport: B, verified: false },
  { id: "d",               name: "D",                      file: "d/read_cookies_client.d",                  transport: B, verified: false },
  { id: "haskell",         name: "Haskell",                file: "haskell/ReadCookiesClient.hs",             transport: B, verified: false },
  { id: "ocaml",           name: "OCaml",                  file: "ocaml/read_cookies_client.ml",             transport: B, verified: false },
  { id: "commonlisp",      name: "Common Lisp",            file: "commonlisp/read-cookies-client.lisp",      transport: B, verified: false },
  { id: "chicken-scheme",  name: "Chicken Scheme",         file: "chicken-scheme/read-cookies-client.scm",   transport: B, verified: false },
  { id: "chez-scheme",     name: "Chez Scheme",            file: "chez-scheme/read-cookies-client.ss",       transport: B, verified: false },
  { id: "gambit-scheme",   name: "Gambit Scheme",          file: "gambit-scheme/read-cookies-client.scm",    transport: B, verified: false },
  { id: "factor",          name: "Factor",                 file: "factor/read-cookies-client.factor",        transport: B, verified: false },
  { id: "forth",           name: "Forth",                  file: "forth/read_cookies_client.fs",             transport: B, verified: false },
  { id: "prolog",          name: "Prolog (SWI)",           file: "prolog/read_cookies_client.pl",            transport: B, verified: false },
  { id: "rexx",            name: "Rexx",                   file: "rexx/read_cookies_client.rex",             transport: B, verified: false },
  { id: "icon",            name: "Icon",                   file: "icon/read_cookies_client.icn",             transport: B, verified: false },
  { id: "newlisp",         name: "newLISP",                file: "newlisp/read_cookies_client.lsp",          transport: B, verified: false },
  { id: "io",              name: "Io",                     file: "io/read_cookies_client.io",                transport: A, verified: false },
  { id: "vala",            name: "Vala",                   file: "vala/read_cookies_client.vala",            transport: B, verified: false },
  { id: "eiffel",          name: "Eiffel",                 file: "eiffel/read_cookies_client.e",             transport: B, verified: false },
  { id: "c",               name: "C",                      file: "c/read_cookies_client.c",                  transport: B, verified: true },
  { id: "cpp",             name: "C++",                    file: "cpp/read_cookies_client.cpp",              transport: B, verified: true },
  { id: "rust",            name: "Rust",                   file: "rust/read_cookies_client.rs",              transport: B, verified: true },
  { id: "freebasic",       name: "FreeBASIC",              file: "freebasic/read_cookies_client.bas",        transport: B, verified: false },
  { id: "pony",            name: "Pony",                   file: "pony/read_cookies_client.pony",            transport: B, verified: false },
  { id: "wren",            name: "Wren",                   file: "wren/read_cookies_client.wren",            transport: B, verified: false },
  { id: "janet",           name: "Janet",                  file: "janet/read_cookies_client.janet",          transport: B, verified: false },
  { id: "fennel",          name: "Fennel",                 file: "fennel/read_cookies_client.fnl",           transport: B, verified: false },
  { id: "fortran",         name: "Fortran",                file: "fortran/read_cookies_client.f90",          transport: B, verified: false },
  { id: "ada",             name: "Ada",                    file: "ada/read_cookies_client.adb",              transport: B, verified: false },
  { id: "cobol",           name: "COBOL",                  file: "cobol/read_cookies_client.cbl",            transport: B, verified: false },
  { id: "make",            name: "Make",                   file: "make/ReadCookiesClient.mk",                transport: B, verified: false },
  { id: "cmake",           name: "CMake",                  file: "cmake/ReadCookiesClient.cmake",            transport: B, verified: false },
  { id: "nix",             name: "Nix",                    file: "nix/read_cookies_client.nix",              transport: B, verified: false },
];

const REQUIRED_MARKERS = [/v1\/request/, /v1\/cookies\/count/, /authorization/i];

function lint({ write = false } = {}) {
  const errors = [];
  const ids = new Set();

  if (LANGS.length !== 100) {
    errors.push(`LANGS has ${LANGS.length} entries, expected exactly 100`);
  }
  for (const lang of LANGS) {
    if (ids.has(lang.id)) errors.push(`duplicate id: ${lang.id}`);
    ids.add(lang.id);
    // every language directory must carry its own usage README; root-level
    // files (e.g. bash's curl.md) are covered by the sdk/README.md itself
    const fileDir = dirname(lang.file);
    const readmeDir = fileDir === "." ? SDK_DIR : join(SDK_DIR, fileDir);
    try {
      accessSync(join(readmeDir, "README.md"), constants.R_OK);
    } catch {
      errors.push(`${lang.id}: missing README.md (run gen-docs.mjs)`);
    }
    const file = join(SDK_DIR, lang.file);
    try {
      accessSync(file, constants.R_OK);
    } catch {
      errors.push(`${lang.id}: missing file ${lang.file}`);
      continue;
    }
    const content = readFileSync(file, "utf8");
    if (content.length < 200) errors.push(`${lang.id}: file too small (${content.length} bytes)`);
    // Per-language usage doc must exist next to the client (generated by gen-docs.mjs).
    const docPath = join(SDK_DIR, dirname(lang.file), "README.md");
    try {
      accessSync(docPath, constants.R_OK);
      const doc = readFileSync(docPath, "utf8");
      if (!/v1\/cookies\/count/.test(doc) || !/Bearer/.test(doc)) {
        errors.push(`${lang.id}: usage doc ${docPath} is missing required sections`);
      }
    } catch {
      errors.push(`${lang.id}: missing usage doc (run node sdk/gen-docs.mjs) ${docPath}`);
    }
    for (const marker of REQUIRED_MARKERS) {
      if (!marker.test(content)) {
        errors.push(`${lang.id}: missing required marker ${marker} in ${lang.file}`);
      }
    }
    if (!/READ_COOKIES_TOKEN|token/i.test(content)) {
      errors.push(`${lang.id}: no token source found in ${lang.file}`);
    }
  }

  if (write) {
    const rows = LANGS.map((l) => {
      const docRel = l.id === "bash" ? "README.md" : `${dirname(l.file)}/README.md`;
      return `| ${l.name} | [doc](${docRel}) | \`${l.file}\` | ${l.transport === A ? "native http" : "curl subprocess"} | ${l.verified ? "✅ runtime-verified" : "🔎 lint-verified"} |`;
    }).join("\n");
    const index = `# read-cookies SDK Index — 100 languages

Every entry is a thin, dependency-free client for the local daemon's HTTP API
(see ../docs/api.md). Two transport styles:

- **native http** — the language's standard-library HTTP stack
- **curl subprocess** — shells out to the macOS system curl (always present);
  used where the language has no native HTTP(S) client in its stdlib

Auth: \`Authorization: Bearer <token>\` from \`~/.read-cookies/token\`.
Overridable via \`READ_COOKIES_BASE_URL\` / \`READ_COOKIES_TOKEN\` / \`READ_COOKIES_TOKEN_FILE\`.

| Language | 文档 | Client | Transport | Status |
|---|---|---|---|
${rows}

Adding a language: create the client dir/file, add an entry to LANGS in
lint.mjs, then run \`node sdk/lint.mjs --write\` (enforces exactly 100 entries
and regenerates this index + manifest.json). Runtime-verify with
\`node sdk/verify.mjs\` when a toolchain is available.
`;
    writeFileSync(join(SDK_DIR, "SDK_INDEX.md"), index);
    const manifest = {
      generatedBy: "sdk/lint.mjs --write",
      apiDocs: "../docs/api.md",
      daemonDefault: "http://127.0.0.1:7666",
      tokenFile: "~/.read-cookies/token",
      env: ["READ_COOKIES_BASE_URL", "READ_COOKIES_TOKEN", "READ_COOKIES_TOKEN_FILE"],
      languages: LANGS.map(({ id, name, file, transport, verified }) => ({ id, name, file, transport, verified: !!verified })),
    };
    writeFileSync(join(SDK_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    console.log("wrote manifest.json + SDK_INDEX.md");
  }

  if (errors.length > 0) {
    for (const e of errors) console.error("LINT:", e);
    console.error(`lint: FAILED with ${errors.length} problem(s), ${LANGS.length} entries`);
    return false;
  }
  const native = LANGS.filter((l) => l.transport === A).length;
  const curlish = LANGS.filter((l) => l.transport === B).length;
  console.log(`lint: OK — 100 language SDKs (${native} native-http, ${curlish} curl-subprocess)`);
  return true;
}

const isMain = process.argv[1] !== undefined && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href;
if (isMain) {
  const ok = lint({ write: process.argv.includes("--write") });
  process.exit(ok ? 0 : 1);
}
