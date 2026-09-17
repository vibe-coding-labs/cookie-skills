import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BASE64_MARKER, SecretScrubber, base64Candidates } from "../src/redact.ts";
import { executeProxiedRequest, type CookieGatherer } from "../src/httpproxy.ts";
import type { CookieEntry } from "../src/types.ts";

const SECRET = "s3cr3t-SessionValue-9f8e7d6c";
const SHORT_SECRET = "abc";

function entry(patch: Partial<CookieEntry> = {}): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host: "127.0.0.1",
    name: "sid",
    value: SECRET,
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

async function listen(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void): Promise<{ server: import("node:http").Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

function close(server: import("node:http").Server): void {
  server.closeAllConnections();
  server.close();
}

test("SecretScrubber ignores secrets shorter than MIN_SECRET_LEN", () => {
  const s = new SecretScrubber();
  s.add(SHORT_SECRET, "cookie");
  s.add("", "cookie");
  assert.equal(s.size, 0);
  assert.equal(s.scrubText(`value=${SHORT_SECRET}; next`).text, `value=${SHORT_SECRET}; next`);
});

test("SecretScrubber replaces every literal occurrence and counts hits", () => {
  const s = new SecretScrubber();
  s.add(SECRET, "cookie");
  const text = `Cookie: sid=${SECRET}\nagain ${SECRET} and ${SECRET}`;
  const { text: out, hits } = s.scrubText(text);
  assert.equal(hits, 3);
  assert.equal(out.includes(SECRET), false);
  assert.equal(out.split("[REDACTED:cookie-value]").length - 1, 3);
});

test("SecretScrubber removes longer values before contained shorter ones", () => {
  const s = new SecretScrubber();
  s.add("AAAA1111", "cookie");
  s.add("AAAA1111BBBB2222", "cookie");
  const { text, hits } = s.scrubText("x AAAA1111BBBB2222 y");
  assert.equal(text, "x [REDACTED:cookie-value] y");
  assert.equal(hits, 1);
});

test("SecretScrubber scrubBase64 finds values at all three byte alignments", () => {
  const s = new SecretScrubber();
  s.add(SECRET, "cookie");
  const v = Buffer.from(SECRET, "utf8");
  for (const prefix of [Buffer.alloc(0), Buffer.alloc(1), Buffer.alloc(2), Buffer.from("ok"), Buffer.from("padding--")]) {
    const stream = Buffer.concat([Buffer.from("HEAD-DATA"), prefix, v, Buffer.from("TAIL")]).toString("base64");
    const { text, hits } = s.scrubBase64(stream);
    assert.equal(hits >= 1, true, `alignment with ${prefix.length}-byte prefix must match`);
    assert.equal(text.includes(Buffer.from(SECRET).toString("base64").slice(0, 12)), false, "raw base64 of secret must be gone");
    assert.equal(text.includes(BASE64_MARKER), true);
  }
});

test("base64Candidates produces at least one candidate for a real-world token", () => {
  const token = "ya29.a0AfB_byH3nQ-domain-echo-test-token";
  assert.equal(base64Candidates(token).length >= 1, true);
  for (const c of base64Candidates(token)) {
    assert.equal(/^[A-Za-z0-9+/\-_]+$/.test(c), true, "candidate must be pure base64 alphabet");
  }
});

test("executeProxiedRequest scrubs a cookie value reflected in the response body and headers", async () => {
  const { server, url } = await listen((req, res) => {
    const cookie = req.headers.cookie ?? "";
    res.writeHead(200, {
      "content-type": "application/json",
      "x-echo-cookie": cookie, // misbehaving/echo server copies the request header out
    });
    res.end(JSON.stringify({ headers: { cookie }, note: "echo" }));
  });
  try {
    const response = await executeProxiedRequest({ url: `${url}/echo` }, gather([entry()]));
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes(SECRET), false, "the raw cookie value must not survive anywhere in the response");
    assert.equal(response.body?.includes("[REDACTED:cookie-value]"), true, "body hit is replaced");
    assert.equal(response.headers["x-echo-cookie"]?.includes("[REDACTED:cookie-value]"), true, "header hit is replaced");
    assert.equal(response.redactedOccurrences >= 2, true, "body + header hits are counted");
  } finally {
    close(server);
  }
});

test("executeProxiedRequest scrubs injected credentials echoed through a redirect Location", async () => {
  const { server, url } = await listen((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `/final?leak=${encodeURIComponent(req.headers.cookie ?? "")}` });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`done ${req.url}`);
  });
  try {
    const response = await executeProxiedRequest(
      { url: `${url}/redirect`, followRedirects: true },
      gather([entry()]),
    );
    assert.equal(response.status, 200);
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes(SECRET), false, "redirect Location and final url must be scrubbed");
    assert.equal(response.redirectChain[0]?.location.includes("[REDACTED:cookie-value]"), true);
    assert.equal(response.url.includes("[REDACTED:cookie-value]"), true);
  } finally {
    close(server);
  }
});

test("executeProxiedRequest scrubs an injected localStorage credential echoed back", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ authorization: req.headers.authorization ?? "" }));
  });
  const injectCredential = async (): Promise<string | null> => "tok_" + "Z".repeat(24);
  try {
    const response = await executeProxiedRequest(
      { url: `${url}/echo-auth`, auth: { source: "local-storage", origin: "https://x.example", key: "api_token" } },
      gather([]),
      injectCredential,
    );
    const serialized = JSON.stringify(response);
    assert.equal(serialized.includes("tok_ZZZZ"), false, "the credential value must not survive");
    assert.equal(response.body?.includes("[REDACTED:credential]"), true);
  } finally {
    close(server);
  }
});

test("executeProxiedRequest leaves responses untouched when nothing was injected", async () => {
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, markers: "[REDACTED:cookie-value]" }));
  });
  try {
    const response = await executeProxiedRequest({ url: `${url}/plain` }, gather([]));
    assert.equal(response.redactedOccurrences, 0);
    assert.equal(response.body, JSON.stringify({ ok: true, markers: "[REDACTED:cookie-value]" }));
  } finally {
    close(server);
  }
});

test("scrubSecrets:false returns the byte-faithful response (caller's decision)", async () => {
  const { server, url } = await listen((req, res) => {
    const cookie = req.headers.cookie ?? "";
    res.writeHead(200, { "content-type": "application/json", "x-echo-cookie": cookie });
    res.end(JSON.stringify({ headers: { cookie } }));
  });
  try {
    const response = await executeProxiedRequest(
      { url: `${url}/echo`, scrubSecrets: false },
      gather([entry()]),
    );
    // The caller explicitly asked for the unmodified response — the tool must
    // not silently rewrite the body the caller's flow depends on.
    assert.equal(response.body?.includes(SECRET), true, "body must be byte-faithful");
    assert.equal(response.headers["x-echo-cookie"]?.includes(SECRET), true, "headers must be byte-faithful");
    assert.equal(response.redactedOccurrences, 0);
  } finally {
    close(server);
  }
});

test("scrubSecrets:true scrubs exactly like the default (undefined)", async () => {
  const { server, url } = await listen((req, res) => {
    const cookie = req.headers.cookie ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ headers: { cookie } }));
  });
  try {
    for (const scrubSecrets of [undefined, true]) {
      const response = await executeProxiedRequest(
        { url: `${url}/echo`, scrubSecrets },
        gather([entry()]),
      );
      assert.equal(response.body?.includes(SECRET), false, `scrubSecrets=${scrubSecrets} must scrub`);
      assert.equal(response.body?.includes("[REDACTED:cookie-value]"), true);
    }
  } finally {
    close(server);
  }
});
