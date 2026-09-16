import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  buildCookieHeader,
  shouldInject,
  scrubResponseHeaders,
  methodForRedirect,
  headersForHop,
  executeProxiedRequest,
  type CookieGatherer,
} from "../src/httpproxy.ts";
import type { CookieEntry } from "../src/types.ts";

function entry(patch: Partial<CookieEntry> = {}): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host: ".github.com",
    name: "sid",
    value: "SECRET_VALUE",
    path: "/",
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    createdAt: null,
    expiresAt: null,
    session: true,
    ...patch,
  };
}

const gather = (entries: CookieEntry[]): CookieGatherer => async () => ({ entries });

test("shouldInject scopes cookies by host suffix", () => {
  const target = new URL("https://api.github.com/x");
  assert.equal(shouldInject(entry({ host: ".github.com" }), target), true, "domain cookie matches subdomain");
  assert.equal(shouldInject(entry({ host: "github.com" }), new URL("https://github.com/x")), true, "host cookie matches itself");
  assert.equal(shouldInject(entry({ host: "github.com" }), target), false, "host-only cookie must not go to subdomain");
  assert.equal(shouldInject(entry({ host: ".evil.com" }), target), false, "foreign domain never matches");
});

test("shouldInject never sends secure cookies over plain http", () => {
  assert.equal(shouldInject(entry({ secure: true }), new URL("https://github.com/")), true);
  assert.equal(shouldInject(entry({ secure: true }), new URL("http://github.com/")), false);
});

test("buildCookieHeader orders longer paths first", () => {
  const header = buildCookieHeader([
    entry({ name: "a", path: "/" }),
    entry({ name: "b", path: "/app/sub" }),
    entry({ name: "c", path: "/app" }),
  ]);
  assert.equal(header, "b=SECRET_VALUE; c=SECRET_VALUE; a=SECRET_VALUE");
});

test("scrubResponseHeaders drops set-cookie and counts it", () => {
  const headers = new Headers();
  headers.set("content-type", "text/plain");
  headers.append("set-cookie", "a=1; Path=/");
  headers.append("set-cookie", "b=2; Path=/");
  const { record, setCookieCount } = scrubResponseHeaders(headers);
  assert.equal(setCookieCount, 2);
  assert.equal(String(record["content-type"]), "text/plain");
  assert.ok(!JSON.stringify(record).includes("a=1"), "cookie values must not survive scrubbing");
});

test("methodForRedirect matches browser semantics", () => {
  assert.deepEqual(methodForRedirect(301, "POST"), { method: "GET", keepBody: false });
  assert.deepEqual(methodForRedirect(302, "POST"), { method: "GET", keepBody: false });
  assert.deepEqual(methodForRedirect(303, "PUT"), { method: "GET", keepBody: false });
  assert.deepEqual(methodForRedirect(307, "POST"), { method: "POST", keepBody: true });
  assert.deepEqual(methodForRedirect(308, "PUT"), { method: "PUT", keepBody: true });
  assert.deepEqual(methodForRedirect(302, "GET"), { method: "GET", keepBody: false });
});

test("headersForHop strips cookie and cross-origin authorization", () => {
  const spec = { url: "https://a.com/", headers: { authorization: "Bearer x", "x-custom": "y", cookie: "evil=1" } };
  const same = headersForHop(spec, new URL("https://a.com/z"), new URL("https://a.com/"));
  assert.equal(same["authorization"], "Bearer x", "authorization kept same-origin");
  assert.equal(same["x-custom"], "y");
  assert.equal(same["cookie"], undefined, "agent-supplied cookie header always dropped");
  const cross = headersForHop(spec, new URL("https://b.com/z"), new URL("https://a.com/"));
  assert.equal(cross["authorization"], undefined, "authorization dropped cross-origin");
});

test("executeProxiedRequest injects scoped cookies and scrubs the response", async () => {
  let upstreamCookie: string | null = null;
  const upstream = createServer((req, res) => {
    upstreamCookie = req.headers.cookie ?? null;
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "new=1; Path=/" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const { port } = upstream.address() as AddressInfo;
  try {
    const response = await executeProxiedRequest(
      { url: `http://127.0.0.1:${port}/api`, browser: "all" },
      gather([
        entry({ host: "127.0.0.1" }),
        entry({ host: ".github.com" }), // must NOT be attached (different host)
      ]),
    );
    const cookieSeen = String(upstreamCookie);
    assert.equal(cookieSeen, "sid=SECRET_VALUE", "matching cookie injected");
    assert.ok(!cookieSeen.includes("github"), "unscoped cookie not attached");
    assert.equal(response.status, 200);
    assert.equal(response.setCookieCount, 1, "upstream set-cookie counted");
    assert.ok(!JSON.stringify(response).includes("new=1"), "dropped set-cookie value must not reach the agent");
    assert.equal(response.body, '{"ok":true}');
    assert.deepEqual(response.cookiesInjected, [{ browser: "chrome", profile: "Default", host: "127.0.0.1", count: 1 }]);
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("executeProxiedRequest follows redirects and re-scopes cookies per hop", async () => {
  const seen: (string | undefined)[] = [];
  const upstream = createServer((req, res) => {
    seen.push(req.headers.cookie);
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/final" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("done");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const { port } = upstream.address() as AddressInfo;
  try {
    const response = await executeProxiedRequest(
      { url: `http://127.0.0.1:${port}/redirect`, followRedirects: true },
      gather([entry({ host: "127.0.0.1" })]),
    );
    assert.equal(response.status, 200);
    assert.equal(response.body, "done");
    assert.equal(response.redirectChain.length, 1);
    assert.deepEqual(seen, ["sid=SECRET_VALUE", "sid=SECRET_VALUE"], "cookie re-injected on the redirected hop");
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("executeProxiedRequest does not follow redirects by default and returns 3xx", async () => {
  const upstream = createServer((req, res) => {
    res.writeHead(302, { location: "/final" });
    res.end();
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const { port } = upstream.address() as AddressInfo;
  try {
    const response = await executeProxiedRequest({ url: `http://127.0.0.1:${port}/start` }, gather([]));
    assert.equal(response.status, 302);
    assert.equal(response.headers["location"], "/final");
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("executeProxiedRequest rejects unsupported protocols and invalid URLs", async () => {
  await assert.rejects(executeProxiedRequest({ url: "ftp://example.com/" }, gather([])), /unsupported protocol/);
  await assert.rejects(executeProxiedRequest({ url: "not-a-url" }, gather([])), /invalid URL/);
});
