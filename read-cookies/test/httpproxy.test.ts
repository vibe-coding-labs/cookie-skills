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
  applyParams,
  resolveRequestBody,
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

test("headersForHop strips conflicting headers and cross-origin authorization", () => {
  const spec = {
    url: "https://a.com/",
    headers: { authorization: "Bearer x", "x-custom": "y", cookie: "evil=1", host: "a.com", "content-length": "5" },
    headersList: [["set-thing", "1"], ["x-multi", "first"], ["x-multi", "second"]] as [string, string][],
  };
  const same = headersForHop(spec, new URL("https://a.com/z"), new URL("https://a.com/"));
  const find = (name: string): string[] =>
    same.filter(([n]) => n.toLowerCase() === name.toLowerCase()).map(([, v]) => v);
  assert.deepEqual(find("authorization"), ["Bearer x"], "authorization kept same-origin");
  assert.deepEqual(find("x-custom"), ["y"]);
  assert.deepEqual(find("cookie"), [], "agent-supplied cookie header always dropped");
  assert.deepEqual(find("host"), [], "host derived from URL, never from agent");
  assert.deepEqual(find("content-length"), [], "content-length derived from body, never from agent");
  assert.deepEqual(find("x-multi"), ["first", "second"], "duplicate headers preserved in order");

  const cross = headersForHop(spec, new URL("https://b.com/z"), new URL("https://a.com/"));
  assert.equal(cross.filter(([n]) => n.toLowerCase() === "authorization").length, 0, "authorization dropped cross-origin");
});

test("applyParams merges and URL-encodes query parameters", () => {
  const url = new URL("https://api.example.com/list?limit=10");
  applyParams(url, { q: "cookie jar", lang: "中文", page: 2 });
  assert.equal(url.searchParams.get("limit"), "10", "existing query preserved");
  assert.equal(url.searchParams.get("q"), "cookie jar");
  assert.equal(url.searchParams.get("lang"), "中文");
  assert.equal(url.searchParams.get("page"), "2");
  assert.ok(url.toString().includes("q=cookie+jar"), "values are URL-encoded (urlencoded form)");

  const url2 = new URL("https://api.example.com/");
  applyParams(url2, [["b", "2"], ["a", "1"], ["a", "3"]]);
  assert.deepEqual(url2.searchParams.getAll("a"), ["1", "3"], "pairs keep order and duplicates");
});

test("resolveRequestBody prefers binary and skips bodyless methods", () => {
  const bytes = Buffer.from([0x00, 0xff, 0x89, 0x50]);
  const spec = { url: "https://a.com/", body: "text", bodyBase64: bytes.toString("base64") };
  assert.deepEqual(resolveRequestBody("POST", spec), bytes, "bodyBase64 wins over body");
  assert.equal(resolveRequestBody("GET", spec), undefined);
  assert.equal(resolveRequestBody("HEAD", spec), undefined);
  assert.equal(resolveRequestBody("DELETE", { url: "", body: "gone" }), "gone", "DELETE may carry a body");
  assert.throws(() => resolveRequestBody("POST", { url: "", bodyBase64: "!!!not-base64!!!" }), /base64/);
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

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  rawHeaders: string[];
  body: Buffer;
}

async function startRecordingUpstream(): Promise<{ handle: { port: number; last: () => RecordedRequest | undefined; close: () => Promise<void> } }> {
  let last: RecordedRequest | undefined;
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      last = { method: req.method, url: req.url, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as AddressInfo).port;
  return {
    handle: {
      port,
      last: () => last,
      close: () =>
        new Promise<void>((resolve) => {
          upstream.closeAllConnections();
          upstream.close(() => resolve());
        }),
    },
  };
}

const emptyGather: CookieGatherer = async () => ({ entries: [] });

test("executeProxiedRequest carries binary bodies byte-for-byte (multipart-like)", async () => {
  const { handle } = await startRecordingUpstream();
  try {
    const binary = Buffer.concat([Buffer.from([0x00, 0x01, 0xff, 0xfe]), Buffer.from("--boundary\r\nContent-Disposition\r\n", "utf8"), Buffer.from([0x80, 0x7f])]);
    const response = await executeProxiedRequest(
      {
        url: `http://127.0.0.1:${handle.port}/upload`,
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=boundary" },
        bodyBase64: binary.toString("base64"),
      },
      emptyGather,
    );
    assert.equal(response.status, 200);
    const seen = handle.last();
    assert.ok(seen, "upstream received a request");
    assert.ok(Buffer.compare(seen.body, binary) === 0, "binary body arrived byte-for-byte");
    const contentType = seen.rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase());
    assert.ok(contentType.includes("content-type"), "content-type header present");
  } finally {
    await handle.close();
  }
});

test("executeProxiedRequest supports DELETE with body and WebDAV verbs", async () => {
  const { handle } = await startRecordingUpstream();
  try {
    await executeProxiedRequest({ url: `http://127.0.0.1:${handle.port}/items/7`, method: "DELETE", body: '{"reason":"cleanup"}' }, emptyGather);
    assert.equal(handle.last()?.method, "DELETE");
    assert.equal(handle.last()?.body.toString("utf8"), '{"reason":"cleanup"}', "DELETE carries its body");

    await executeProxiedRequest({ url: `http://127.0.0.1:${handle.port}/doc`, method: "PROPFIND", headers: { depth: "0" } }, emptyGather);
    assert.equal(handle.last()?.method, "PROPFIND", "arbitrary verbs pass through");
    assert.ok(handle.last()?.rawHeaders.some((h) => h.toLowerCase() === "depth"), "custom headers reach the upstream (undici lowercases names)");
  } finally {
    await handle.close();
  }
});

test("executeProxiedRequest appends params to the URL query", async () => {
  const { handle } = await startRecordingUpstream();
  try {
    await executeProxiedRequest(
      { url: `http://127.0.0.1:${handle.port}/search?q=x`, params: { page: 3, tag: "web dev" } },
      emptyGather,
    );
    assert.equal(handle.last()?.url, "/search?q=x&page=3&tag=web+dev");
  } finally {
    await handle.close();
  }
});

test("executeProxiedRequest decompresses gzip responses transparently", async () => {
  const { gzipSync } = await import("node:zlib");
  const upstream = createServer((req, res) => {
    const compressed = gzipSync(Buffer.from('{"compressed":true}', "utf8"));
    res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
    res.end(compressed);
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as AddressInfo).port;
  try {
    const response = await executeProxiedRequest({ url: `http://127.0.0.1:${port}/gz` }, emptyGather);
    assert.equal(response.status, 200);
    assert.equal(response.body, '{"compressed":true}', "agent sees decompressed body");
    const encoding = response.headers["content-encoding"];
    assert.ok(encoding === undefined || encoding === "identity", `content-encoding must not claim gzip after decompression (got ${String(encoding)})`);
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
});

test("executeProxiedRequest converts POST to GET across 301 and drops the body", async () => {
  const seen: (string | undefined)[] = [];
  const bodies: string[] = [];
  const upstream = createServer((req, res) => {
    seen.push(req.method);
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      if (req.url === "/old") {
        res.writeHead(301, { location: "/new" });
        res.end();
      } else {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("after-redirect");
      }
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as AddressInfo).port;
  try {
    const response = await executeProxiedRequest(
      { url: `http://127.0.0.1:${port}/old`, method: "POST", body: "payload", followRedirects: true },
      emptyGather,
    );
    assert.equal(response.status, 200);
    assert.equal(response.body, "after-redirect");
    assert.deepEqual(seen, ["POST", "GET"], "301 switches POST to GET");
    assert.deepEqual(bodies, ["payload", ""], "body dropped after method switch");
  } finally {
    upstream.closeAllConnections();
    upstream.close();
  }
});
