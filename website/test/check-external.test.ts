import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_DATA_URL, isAllowlistedDataCall, scanText } from "../scripts/check-external.mjs";

const JS = "app.js";

test("GitHub 仓库 API 的 fetch 被放行", () => {
  const allowed = scanText(JS, `fetch("${ALLOWED_DATA_URL}",{headers:{accept:"application/vnd.github+json"}})`);
  assert.deepEqual(allowed.problems, []);
  assert.equal(allowed.allowed, 1);
});

test("放行带 query 的同一端点", () => {
  assert.equal(isAllowlistedDataCall(`${ALLOWED_DATA_URL}?t=1`), true);
});

test("其它远程 fetch 仍然失败", () => {
  for (const url of [
    "https://api.github.com/repos/vibe-coding-labs/other",
    "https://api.github.com/repos/vibe-coding-labs/cookie-skills/../other",
    "https://example.com/x",
    "//cdn.example.com/lib.js",
    // a lookalike origin must not slip through a naive prefix check
    "https://api.github.com.evil.test/repos/vibe-coding-labs/cookie-skills",
  ]) {
    const r = scanText(JS, `fetch("${url}")`);
    assert.equal(r.allowed, 0, url);
    assert.equal(r.problems.length, 1, url);
  }
});

test("XHR 与 importScripts 没有放行名单", () => {
  const xhr = scanText(
    JS,
    `const x=new XMLHttpRequest();x.open("GET","${ALLOWED_DATA_URL}")`,
  );
  assert.equal(xhr.allowed, 0);
  assert.equal(xhr.problems.length, 1);
  const worker = scanText(JS, `importScripts("${ALLOWED_DATA_URL}")`);
  assert.equal(worker.allowed, 0);
  assert.equal(worker.problems.length, 1);
});

test("远程资源加载一律失败（含 html 与 css）", () => {
  const html = scanText(
    "index.html",
    `<script src="https://cdn.example.com/a.js"></script><link rel="stylesheet" href="//fonts.example.com/x.css">`,
  );
  assert.equal(html.allowed, 0);
  assert.equal(html.problems.length, 2);

  const css = scanText(
    "index.css",
    `@import url("https://cdn.example.com/x.css");body{background:url(https://cdn.example.com/a.png)}`,
  );
  // @import(...) and its url(...) both match the stylesheet, so it is reported
  // twice; the count that matters is "non-zero and every remote ref named".
  assert.equal(css.problems.length, 3);
  assert.ok(css.problems.some((p) => p.includes("cdn.example.com/x.css")));
  assert.ok(css.problems.some((p) => p.includes("cdn.example.com/a.png")));
});

test("本地相对资源与 data: URI 不算外链", () => {
  const html = scanText("index.html", `<script src="./assets/a.js"></script><img src="data:image/png;base64,AA==">`);
  assert.deepEqual(html.problems, []);
  const css = scanText("index.css", `body{background:url(data:image/svg+xml;utf8,<svg/>)}`);
  assert.deepEqual(css.problems, []);
});

test("纯超链接不算资源加载", () => {
  const html = scanText("index.html", `<a href="https://github.com/vibe-coding-labs/cookie-skills">GitHub</a>`);
  assert.deepEqual(html.problems, []);
});
