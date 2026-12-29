/**
 * Build-output guard: apart from one allowlisted data call, the site must make
 * zero external requests.
 *
 * Three kinds of reference are treated differently:
 *
 * 1. Resource loads (script src, stylesheet href, @import, url() in CSS,
 *    <link>/<img>/<font>) may never point at a remote origin — no allowlist.
 * 2. Network calls that survive minification with a URL literal in the call
 *    itself (`fetch("https://…")`, `xhr.open(…, "https://…")`,
 *    `importScripts`, `EventSource`, `WebSocket`, `sendBeacon`, `new Request`)
 *    fail the build, with exactly one exception: a plain GET of the public
 *    GitHub repo endpoint, so the star badge can be live instead of shipping a
 *    build-time snapshot that goes stale. That call sends no site data and
 *    carries no credentials.
 * 3. A minifier may pass the URL through a variable (`fetch(N_)`), which no
 *    static scan can resolve. The build therefore *also* ships the runtime
 *    proof: test/live-network.test.ts drives the built site in Chromium and
 *    fails if any request leaves for a host other than this one. Static scan
 *    plus runtime capture is the guarantee.
 *
 * Plain hyperlinks (<a href>) and XML namespace URIs are not resource loads
 * and are ignored — the page legitimately links to GitHub.
 *
 * The scanner is a plain function of text so test/check-external.test.ts can
 * assert both halves of the rule without building the site.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The single external data endpoint the page may call. */
export const ALLOWED_DATA_URL = "https://api.github.com/repos/vibe-coding-labs/cookie-skills";

const LOADS = [
  /<script[^>]+src=\s*["'](?!#)([^"']+)["']/gi,
  /<link[^>]+href=\s*["'](?!#)([^"']+)["']/gi,
  /@import\s+(?:url\()?\s*["']([^"')]+)/gi,
  /url\(\s*["']?(?!data:)([^"')]+)/gi,
  /<img[^>]+src=\s*["'](?!#)([^"']+)["']/gi,
];

/** Network entry points that take the target URL as their first literal. */
const NET_CALLS = [
  [/fetch\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "fetch"],
  [/\.open\(\s*["'`][A-Z]+["'`]\s*,\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "XHR.open"],
  [/importScripts\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "importScripts"],
  [/new\s+EventSource\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "EventSource"],
  [/new\s+WebSocket\(\s*["'`]((?:wss?:|https?:)?\/\/[^"'`]+)["'`]/g, "WebSocket"],
  [/sendBeacon\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "sendBeacon"],
  [/new\s+Request\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g, "Request"],
];

const isRemote = (ref) => /^(https?:|wss?:)?\/\//i.test(ref) || ref.startsWith("//");

/** The URL literal itself, without any trailing quote the regex kept. */
function urlLiteral(raw) {
  const cut = raw.search(/["'`\s)]/);
  return cut === -1 ? raw : raw.slice(0, cut);
}

/**
 * True only for the allowlisted endpoint. A query string is allowed (it cannot
 * change the target host or path); anything else — another repo, a lookalike
 * host, http instead of https — is not.
 */
export function isAllowlistedDataCall(raw) {
  const url = urlLiteral(raw);
  if (!url.includes("api.github.com")) return false;
  let parsed;
  try {
    parsed = new URL(url, "https://placeholder.invalid");
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.host === "api.github.com" &&
    parsed.pathname === "/repos/vibe-coding-labs/cookie-skills"
  );
}

/**
 * Scan one emitted file. Returns `{ problems: string[], allowed: number }`.
 */
export function scanText(file, text) {
  const problems = [];
  let allowed = 0;

  if (/\.html$|\.css$/.test(file)) {
    for (const re of LOADS) {
      for (const m of text.matchAll(re)) {
        const ref = m[1].trim();
        if (isRemote(ref)) problems.push(`${file}: external load ${ref}`);
      }
    }
  }

  if (file.endsWith(".js")) {
    // A bare fetch() over a variable is the Vite module-preload polyfill, which
    // only fetches same-origin `<link rel=modulepreload>` hrefs the build emitted.
    for (const [re, kind] of NET_CALLS) {
      for (const m of text.matchAll(re)) {
        const verb = kind === "fetch" ? "fetch" : kind;
        if (verb === "fetch" && isAllowlistedDataCall(m[1])) {
          allowed += 1;
          continue;
        }
        problems.push(`${file}: ${verb} to ${m[1]}`);
      }
    }
  }

  return { problems, allowed };
}

/** Scan a directory tree of build output. */
export function scanDir(dir) {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);

  const problems = [];
  let checked = 0;
  let allowed = 0;
  for (const file of files) {
    if (!/\.(html|css|js)$/.test(file)) continue;
    checked += 1;
    const result = scanText(file, readFileSync(file, "utf8"));
    problems.push(...result.problems);
    allowed += result.allowed;
  }
  return { problems, checked, allowed };
}

// CLI entry: runs only when this file is executed directly, not when imported
// by the test that exercises scanText / isAllowlistedDataCall.
const invoked = process.argv[1];
if (invoked !== undefined && fileURLToPath(import.meta.url) === invoked) {
  const dist = join(fileURLToPath(new URL(".", import.meta.url)), "..", "dist");
  const { problems, checked, allowed } = scanDir(dist);
  if (problems.length) {
    console.error(`✗ external references found in build (${problems.length}):`);
    for (const p of problems) console.error("  " + p);
    process.exit(1);
  }
  const note =
    allowed === 0
      ? "no external loads, no remote network calls"
      : `no external loads, ${allowed} allowlisted GitHub API call(s)`;
  console.log(`✓ ${checked} build files scanned — ${note}`);
}
