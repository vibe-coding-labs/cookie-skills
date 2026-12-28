/**
 * Build-output guard: the site must make zero external requests.
 *
 * Scans every emitted file for resource-loading references to a remote origin
 * (script src, stylesheet href, @import, url() in CSS, <link>/<img>/<font>).
 * Plain hyperlinks (<a href>) and XML namespace URIs are not resource loads and
 * are ignored — the page legitimately links to GitHub.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(fileURLToPath(new URL(".", import.meta.url)), "..", "dist");

function walk(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const LOADS = [
  /<script[^>]+src=\s*["'](?!#)([^"']+)["']/gi,
  /<link[^>]+href=\s*["'](?!#)([^"']+)["']/gi,
  /@import\s+(?:url\()?\s*["']([^"')]+)/gi,
  /url\(\s*["']?(?!data:)([^"')]+)/gi,
  /<img[^>]+src=\s*["'](?!#)([^"']+)["']/gi,
];

const problems = [];
let checked = 0;
for (const file of walk(dist)) {
  if (!/\.(html|css|js)$/.test(file)) continue;
  checked += 1;
  const text = readFileSync(file, "utf8");
  if (/\.html$|\.css$/.test(file)) {
    for (const re of LOADS) {
      for (const m of text.matchAll(re)) {
        const ref = m[1].trim();
        if (/^(https?:)?\/\//i.test(ref) || ref.startsWith("//")) {
          problems.push(`${file}: external load ${ref}`);
        }
      }
    }
  }
  // JS: flag network calls that target an absolute URL literal. A bare fetch()
  // over a variable is the Vite module-preload polyfill, which only fetches
  // same-origin `<link rel=modulepreload>` hrefs the build itself emitted.
  if (file.endsWith(".js")) {
    const NET = [
      /fetch\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g,
      /XMLHttpRequest[^;]{0,120}?\.open\(\s*["'`][A-Z]+["'`]\s*,\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g,
      /importScripts\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g,
    ];
    for (const re of NET) {
      for (const m of text.matchAll(re)) {
        problems.push(`${file}: network call to ${m[1]}`);
      }
    }
  }
}

if (problems.length) {
  console.error(`✗ external references found in build (${problems.length}):`);
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}
console.log(`✓ ${checked} build files scanned — no external loads, no network calls`);
