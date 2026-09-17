import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createScopedToken,
  effectiveCookieControls,
  normalizePolicy,
  savePolicy,
  validatePolicy,
  CookieCapError,
  hashToken,
  type Policy,
} from "../src/policy.ts";
import { startServer } from "../src/server.ts";
import type { CookieEntry } from "../src/types.ts";

const ADMIN = "admin-token-batch9-0123456789";
const SCOPED = "scoped-token-batch9-0123456789";

function entryOf(name: string): CookieEntry {
  return {
    browser: "chrome", profile: "Default", host: ".github.com", name,
    value: `v-${name}`, path: "/", secure: false, httpOnly: true,
    sameSite: "lax", createdAt: null, expiresAt: null, session: true,
  };
}

interface Sut {
  base: string;
  close: () => Promise<void>;
  dir: string;
}

/** Server with a fixture gatherer exposing a configurable candidate set. */
async function spawnWith(policy: Policy, candidates: CookieEntry[]): Promise<Sut> {
  const dir = mkdtempSync(join(tmpdir(), "rc-batch9-"));
  const policyFile = join(dir, "policy.json");
  savePolicy(policy, policyFile);
  const server = await startServer({
    port: 0,
    token: ADMIN,
    policyFile,
    gather: async () => ({ entries: candidates }),
  });
  return { base: `http://127.0.0.1:${server.port}`, close: server.close, dir };
}

const request = (base: string, url: string, token: string): Promise<Response> =>
  fetch(`${base}/v1/request`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });

const basePolicy = (patch: Partial<Policy> = {}): Policy => normalizePolicy({
  version: 1, default: "allow", deny: [], allow: [],
  tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"], ...patch.tokens }],
  ...patch,
});

// ---------- unit: effectiveCookieControls + validate ----------

test("effectiveCookieControls: token value wins over defaults, defaults fill the gap", () => {
  const p = basePolicy({ defaults: { maxCookies: 5, cookieNames: ["a", "b"] } });
  const tokenExplicit = p.tokens[0];
  if (tokenExplicit === undefined) throw new Error("fixture token missing");
  const merged = effectiveCookieControls(p, { ...tokenExplicit, maxCookies: 2, cookieNames: null });
  assert.deepEqual(merged, { maxCookies: 2, cookieNames: ["a", "b"] }, "token maxCookies wins, default names fill");
  const fromDefaults = effectiveCookieControls(p, { ...tokenExplicit, maxCookies: null, cookieNames: null });
  assert.deepEqual(fromDefaults, { maxCookies: 5, cookieNames: ["a", "b"] }, "no token values -> defaults");
  // admin (entry null) is exempt by design
  assert.deepEqual(effectiveCookieControls(p, null), { maxCookies: null, cookieNames: null });
});

test("validatePolicy: rejects bad maxCookies / cookieNames / adminCanProxy", () => {
  const errors = validatePolicy({
    version: 1, default: "allow", deny: [], allow: [],
    adminCanProxy: "yes",
    defaults: { maxCookies: -1, cookieNames: ["ok", ""] },
    tokens: [{ name: "t", tokenHash: "a".repeat(64), domains: ["x.com"], maxCookies: 0, cookieNames: "sid" as unknown as string[] }],
  });
  const joined = errors.join("\n");
  assert.ok(joined.includes("adminCanProxy must be a boolean"));
  assert.ok(joined.includes("defaults.maxCookies"));
  assert.ok(joined.includes("defaults.cookieNames"));
  assert.ok(joined.includes("tokens[0]: maxCookies"));
  assert.ok(joined.includes("tokens[0]: cookieNames"));
});

test("policy normalization: adminCanProxy defaults true and round-trips the new fields", () => {
  const p = normalizePolicy({});
  assert.equal(p.adminCanProxy, true, "undefined -> true (backward compatible)");
  const full = normalizePolicy({ adminCanProxy: false, defaults: { maxCookies: 3, cookieNames: ["sid"] } });
  assert.equal(full.adminCanProxy, false);
  assert.equal(full.defaults?.maxCookies, 3);
  assert.deepEqual(full.defaults?.cookieNames, ["sid"]);
});

test("createScopedToken: accepts maxCookies and cookieNames", () => {
  const { policy, entry } = createScopedToken(normalizePolicy({}), "ci", ["github.com"], {
    maxCookies: 4,
    cookieNames: ["user_session", "_gh_sess"],
  });
  assert.equal(entry.maxCookies, 4);
  assert.deepEqual(entry.cookieNames, ["user_session", "_gh_sess"]);
  assert.equal(validatePolicy(policy).length, 0, "created policy validates clean");
});

// ---------- e2e: enforcement at the daemon ----------

test("server: maxCookies cap denies with 403 cookie_cap, never truncates", async () => {
  const p = basePolicy({ tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"], maxCookies: 2 }] });
  const s = await spawnWith(p, [entryOf("a"), entryOf("b"), entryOf("c")]);
  try {
    const res = await request(s.base, "https://github.com/x", SCOPED);
    assert.equal(res.status, 403);
    const body = await res.json() as { error: string };
    assert.ok(body.error.includes("3 cookies"), "error names the candidate count");
    assert.ok(body.error.includes("2"), "error names the cap");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: cookieNames allowlist narrows the injection set", async () => {
  const p = basePolicy({ tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"], cookieNames: ["keep", "alsokeep"] }] });
  const s = await spawnWith(p, [entryOf("keep"), entryOf("drop"), entryOf("alsokeep")]);
  try {
    const res = await request(s.base, "https://github.com/x", SCOPED);
    assert.equal(res.status, 200);
    const body = await res.json() as { cookiesInjected: Array<{ count: number }>; status: number };
    const injected = body.cookiesInjected.reduce((n, g) => n + g.count, 0);
    assert.equal(injected, 2, "only allowlisted names injected");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: policy defaults apply when the token sets nothing", async () => {
  const p = basePolicy({
    defaults: { maxCookies: 2 },
    tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"] }],
  });
  const s = await spawnWith(p, [entryOf("a"), entryOf("b"), entryOf("c")]);
  try {
    const res = await request(s.base, "https://github.com/x", SCOPED);
    assert.equal(res.status, 403, "cap inherited from defaults");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: adminCanProxy=false makes the admin token management-only", async () => {
  const p = basePolicy({ adminCanProxy: false });
  const s = await spawnWith(p, [entryOf("a")]);
  try {
    const proxy = await request(s.base, "https://github.com/x", ADMIN);
    assert.equal(proxy.status, 403);
    const err = (await proxy.json() as { error: string }).error;
    assert.ok(err.includes("adminCanProxy"), "error explains the posture");

    const check = await fetch(`${s.base}/v1/check`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://github.com/x" }),
    });
    assert.equal(check.status, 403, "/v1/check is gated too");

    // the management surface stays available to admin
    const count = await fetch(`${s.base}/v1/cookies/count`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ browser: "chrome", domain: "github.com" }),
    });
    assert.equal(count.status, 200, "count is a management endpoint, still allowed");
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("server: adminCanProxy defaults to true (backward compatible) and scoped tokens unaffected", async () => {
  const p = basePolicy({ tokens: [{ name: "ci", tokenHash: hashToken(SCOPED), domains: ["github.com"] }] });
  const s = await spawnWith(p, [entryOf("a"), entryOf("b")]);
  try {
    const admin = await request(s.base, "https://github.com/x", ADMIN);
    assert.equal(admin.status, 200, "admin proxies by default");
    const scoped = await request(s.base, "https://github.com/x", SCOPED);
    assert.equal(scoped.status, 200, "scoped token unaffected when no caps set");
    const injected = (await scoped.json() as { cookiesInjected: Array<{ count: number }> })
      .cookiesInjected.reduce((n, g) => n + g.count, 0);
    assert.equal(injected, 2);
  } finally {
    await s.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("CookieCapError: message names both numbers", () => {
  const e = new CookieCapError(5, 9);
  assert.ok(e.message.includes("9"));
  assert.ok(e.message.includes("5"));
  assert.equal(e.allowed, 5);
  assert.equal(e.candidates, 9);
});
