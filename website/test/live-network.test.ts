/**
 * Runtime half of the zero-external-request guarantee.
 *
 * check-external.mjs proves statically that the build contains no remote
 * resource loads and no remote network calls beyond the allowlisted GitHub
 * endpoint. A minifier can still route that one URL through a variable, which
 * no static scan can resolve, so this test proves it at runtime: it serves
 * dist/ on 127.0.0.1, opens the site twice in Chromium, and fails if any
 * request leaves for a host other than the site itself and api.github.com —
 * while also asserting the badge renders and the second visit makes no request.
 *
 * Needs Playwright (not a dependency of the site). Point PLAYWRIGHT_MODULE at
 * its entry file when it is not resolvable from this directory; the test
 * reports a skip, never a silent pass, when it cannot load.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "api.github.com"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    "playwright",
    join(ROOT, "node_modules", "playwright", "index.js"),
    "/home/cc11001100/seed-work/node_modules/playwright/index.js",
  ].filter((c) => typeof c === "string" && c.length > 0);
  for (const spec of candidates) {
    try {
      const mod = await import(spec);
      return mod.default ?? mod;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * A browser we can actually drive: a Chromium binary named by
 * PLAYWRIGHT_CHROMIUM exists on disk, and Playwright can launch it. Returns
 * null (→ the test skips) when the environment has no usable browser, so a
 * CI runner without Playwright never hangs on a download.
 */
async function launchBrowser(playwright) {
  const named = process.env.PLAYWRIGHT_CHROMIUM;
  if (typeof named === "string" && named.length > 0 && !existsSync(named)) return null;
  try {
    return await playwright.chromium.launch({
      executablePath: named,
      args: ["--no-sandbox"],
      timeout: 20000,
    });
  } catch {
    return null;
  }
}

function serveDist() {
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
    const file = resolve(DIST, rel);
    // never serve outside dist/
    if (!file.startsWith(DIST + "/") || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((ok) => {
    // 127.0.0.1 only: the project forbids listening on any other interface
    server.listen(0, "127.0.0.1", () => ok(server));
  });
}

test("构建产物在浏览器里只请求自己与 GitHub API，且二次访问命中缓存", async (t) => {
  if (!existsSync(join(DIST, "index.html"))) {
    t.skip("dist/ 不存在，先运行 npm run build");
    return;
  }
  const playwright = await loadPlaywright();
  if (playwright === null) {
    t.skip("找不到 Playwright 模块（设置 PLAYWRIGHT_MODULE 指向其入口后重跑）");
    return;
  }
  const browser = await launchBrowser(playwright);
  if (browser === null) {
    t.skip("没有可启动的 Chromium（设置 PLAYWRIGHT_CHROMIUM 指向浏览器可执行文件后重跑）");
    return;
  }

  const server = await serveDist();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const external = [];
  let apiCalls = 0;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const note = (req) => {
      const host = new URL(req.url()).hostname;
      if (host === "api.github.com") apiCalls += 1;
      if (!ALLOWED_HOSTS.has(host)) external.push(`${req.method()} ${req.url()}`);
    };
    page.on("request", note);

    await page.goto(base, { waitUntil: "networkidle" });
    // a fresh context has no cache, so the first visit must go and fetch the count
    assert.equal(apiCalls, 1, "首次访问应请求一次 GitHub API");
    const first = await page.$$eval("a.repo-badge", (nodes) => nodes.map((n) => n.getAttribute("href")));
    assert.ok(first.includes("https://github.com/vibe-coding-labs/cookie-skills"), "GitHub 徽标应链接到仓库");

    // the count arrives either from GitHub or from the cache; in both cases the
    // slot must stop saying "—"
    await page.waitForFunction(
      () => {
        const el = document.querySelector(".repo-badge-count");
        return el !== null && !el.classList.contains("pending");
      },
      undefined,
      { timeout: 15000 },
    );

    // second visit: a warm cache means no request at all to any other host —
    // not even to the API itself
    const before = apiCalls + external.length;
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(apiCalls + external.length - before, 0, "二次访问仍在发请求，缓存没有生效");

    // any outside host at all is a failure, allowlisted or not
    assert.deepEqual(external, []);
    await ctx.close();
  } finally {
    await browser.close();
    await new Promise((ok) => server.close(ok));
  }
});
