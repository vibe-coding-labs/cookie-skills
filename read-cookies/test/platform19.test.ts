import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { dispatchTool, type McpContext } from "../src/mcp.ts";
import { normalizePolicy } from "../src/policy.ts";
import { AuditLog } from "../src/audit.ts";
import type { CookieGatherer } from "../src/httpproxy.ts";
import type { CookieEntry } from "../src/types.ts";

const RC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "s3cr3t-McpGate-6a4b2c";

function entry(name: string, value = SECRET): CookieEntry {
  return {
    browser: "chrome",
    profile: "Default",
    host: "127.0.0.1",
    name,
    value,
    path: "/",
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    createdAt: null,
    expiresAt: null,
    session: true,
  };
}

const gatherOf =
  (entries: CookieEntry[]): CookieGatherer =>
  async () => ({ entries });

function ctxFor(rawPolicy: unknown, gather: CookieGatherer): McpContext {
  return {
    policy: normalizePolicy(rawPolicy),
    audit: new AuditLog({ enabled: false }),
    gather,
  };
}

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: import("node:http").Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

function close(server: import("node:http").Server): void {
  server.closeAllConnections();
  server.close();
}

// ---------- adminCanProxy=false reaches MCP ----------

test("MCP: adminCanProxy=false rejects cookies_proxy_request with an explainable error", async () => {
  let fetched = false;
  const { server, url } = await listen((_req, res) => { fetched = true; res.end("ok"); });
  try {
    const ctx = ctxFor({ default: "allow", adminCanProxy: false }, gatherOf([entry("sid")]));
    await assert.rejects(
      dispatchTool("cookies_proxy_request", { url: `${url}/x` }, ctx),
      (err: Error) => /adminCanProxy=false/.test(err.message) && /scoped token/.test(err.message),
      "the denial must name the switch and the way out (a scoped token)",
    );
    assert.equal(fetched, false, "no HTTP request is made once the policy denies");
  } finally {
    close(server);
  }
});

test("MCP: adminCanProxy=false also stops cookies_check (it injects the same cookies)", async () => {
  const ctx = ctxFor({ default: "allow", adminCanProxy: false }, gatherOf([entry("sid")]));
  await assert.rejects(
    dispatchTool("cookies_check", { url: "http://127.0.0.1:1/never-fetched" }, ctx),
    /adminCanProxy=false/,
  );
});

test("MCP: adminCanProxy=false does not block read-only cookies_count", async () => {
  const ctx = ctxFor({ default: "allow", adminCanProxy: false }, gatherOf([]));
  const result = await dispatchTool("cookies_count", { browser: "chrome" }, ctx);
  assert.equal(typeof (result as { total: number }).total, "number");
});

// ---------- policy defaults reach MCP ----------

test("MCP: policy defaults maxCookies caps injection and throws CookieCapError, never truncates", async () => {
  let received = "";
  const { server, url } = await listen((req, res) => {
    received = req.headers.cookie ?? "";
    res.end("ok");
  });
  try {
    // Two candidates for the same host; defaults.maxCookies=1 must refuse rather
    // than silently send only one (the target would see a different session).
    const ctx = ctxFor({ default: "allow", defaults: { maxCookies: 1 } }, gatherOf([entry("a"), entry("b")]));
    await assert.rejects(
      dispatchTool("cookies_proxy_request", { url: `${url}/x` }, ctx),
      (err: Error) => err.name === "CookieCapError" && /2 cookies matched but the token allows 1/.test(err.message),
    );
    assert.equal(received, "", "nothing is injected when the cap trips");
  } finally {
    close(server);
  }
});

test("MCP: policy defaults cookieNames narrows injection to the listed names only", async () => {
  let received = "";
  const { server, url } = await listen((req, res) => {
    received = req.headers.cookie ?? "";
    res.end("ok");
  });
  try {
    const ctx = ctxFor({ default: "allow", defaults: { cookieNames: ["sid"] } }, gatherOf([entry("sid"), entry("other", "0ther-value-9z")]));
    const response = (await dispatchTool("cookies_proxy_request", { url: `${url}/x` }, ctx)) as { cookiesInjected: { count: number }[] };
    assert.equal(response.cookiesInjected.reduce((n, s) => n + s.count, 0), 1, "only the allow-listed cookie is injected");
    assert.ok(received.includes("sid="), "the listed cookie goes out");
    assert.ok(!received.includes("other="), "the non-listed cookie never leaves");
  } finally {
    close(server);
  }
});

test("MCP: an empty/default policy behaves exactly as before (no gate regression)", async () => {
  let received = "";
  const { server, url } = await listen((req, res) => {
    received = req.headers.cookie ?? "";
    res.end("ok");
  });
  try {
    const ctx = ctxFor({}, gatherOf([entry("sid")]));
    const response = (await dispatchTool("cookies_proxy_request", { url: `${url}/x` }, ctx)) as { status: number };
    assert.equal(response.status, 200);
    assert.ok(received.includes("sid="), "injection still works when no guard is configured");
  } finally {
    close(server);
  }
});

// ---------- end-to-end over stdio ----------

test("MCP stdio e2e: a lockdown policy makes cookies_proxy_request an isError result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-mcp19-"));
  const policyFile = join(dir, "policy.json");
  writeFileSync(policyFile, JSON.stringify({ default: "deny", adminCanProxy: false }), "utf8");
  const child = spawn(process.execPath, [join(RC_DIR, "src", "cli.ts"), "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, READ_COOKIES_POLICY_FILE: policyFile },
  });
  const lines: string[] = [];
  let pending = "";
  child.stdout.on("data", (d: Buffer) => {
    pending += d.toString();
    let idx: number;
    while ((idx = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, idx).trim();
      pending = pending.slice(idx + 1);
      if (line !== "") lines.push(line);
    }
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  const send = (obj: unknown): void => { child.stdin.write(JSON.stringify(obj) + "\n"); };
  const waitLine = async (): Promise<Record<string, unknown>> => {
    const start = Date.now();
    while (lines.length === 0) {
      if (Date.now() - start > 15000) throw new Error("mcp timeout; stderr: " + stderr.slice(0, 300));
      await new Promise((r) => setTimeout(r, 25));
    }
    return JSON.parse(lines.shift() ?? "{}") as Record<string, unknown>;
  };

  try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await waitLine();
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "cookies_proxy_request", arguments: { url: "http://127.0.0.1:1/x" } } });
    const resp = await waitLine();
    const result = resp.result as { isError?: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.ok(result.content[0]?.text.includes("adminCanProxy=false"), "the lockdown denial is surfaced to the agent");
    assert.ok(result.content[0]?.text.includes("scoped token"), "the error explains how to proceed");
  } finally {
    child.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
});
