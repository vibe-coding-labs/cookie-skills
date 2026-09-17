import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.ts";
import { savePolicy, loadPolicy, hashToken, normalizePolicy, type Policy } from "../src/policy.ts";
import {
  requestAuthorization,
  approveAuthorization,
  authorizationStatus,
  listAuthorizations,
  revokeAuthorization,
  agentTokenFile,
  pendingFile,
} from "../src/authorize.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch10-"));
}

// ---------- loopback-only enforcement ----------

test("server: refuses to bind any non-loopback address", async () => {
  for (const host of ["0.0.0.0", "192.168.1.10", "::", "10.0.0.5"]) {
    await assert.rejects(
      () => startServer({ port: 0, token: "t", host }),
      (err: unknown) => err instanceof Error && err.message.includes("non-loopback"),
      `host ${host} must be rejected`,
    );
  }
});

test("server: loopback aliases are allowed and what actually binds is loopback", async () => {
  const server = await startServer({ port: 0, token: "t", host: "localhost" });
  try {
    assert.equal(server.host, "localhost");
    // macOS resolves localhost to ::1 — fetch via the same alias; the
    // daemon's post-listen guard already proved the bound address is loopback
    const res = await fetch(`http://localhost:${server.port}/health`);
    assert.equal(res.status, 200);
  } finally {
    await server.close();
  }
  const def = await startServer({ port: 0, token: "t" });
  try {
    assert.equal(def.host, "127.0.0.1", "default is loopback");
  } finally {
    await def.close();
  }
});

// ---------- authorization flow ----------

function seedPolicy(home: string, patch: Partial<Policy> = {}): void {
  const p = normalizePolicy({ version: 1, default: "allow", deny: [], allow: [], tokens: [], ...patch });
  savePolicy(p, join(home, "policy.json"));
}

test("authorize: first request pends, approve mints a TTL credential in a 0600 file", () => {
  const home = tempHome();
  try {
    const r1 = requestAuthorization("agent1", ["github.com"], home);
    assert.equal(r1.status, "pending");
    assert.ok(r1.code !== undefined && r1.code.length > 0);
    assert.ok(existsSync(pendingFile("agent1", home)));

    const grant = approveAuthorization("agent1", { days: 7, domains: ["github.com"], maxCookies: 5 }, home);
    const days = grant.binding.daysLeft ?? -1;
    assert.ok(days > 6.9 && days <= 7, `expires in ~7 days, got ${days}`);
    assert.deepEqual(grant.binding.domains, ["github.com"]);
    assert.equal(grant.binding.maxCookies, 5);

    // plaintext in the per-agent file (0600), hash in the policy
    assert.ok(existsSync(grant.tokenFile));
    const mode = statSync(grant.tokenFile).mode & 0o777;
    assert.equal(mode, 0o600, `token file mode ${mode.toString(8)}`);
    const plaintext = readFileSync(grant.tokenFile, "utf8").trim();
    assert.ok(plaintext.startsWith("rct_"));
    const policy = loadPolicy(join(home, "policy.json"));
    const entry = policy.tokens.find((t) => t.name === "agent1");
    assert.ok(entry);
    assert.equal(entry.tokenHash, hashToken(plaintext));
    // pending consumed
    assert.equal(existsSync(pendingFile("agent1", home)), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: inside the validity window no re-authorization is needed", () => {
  const home = tempHome();
  try {
    approveAuthorization("agent2", { days: 30, domains: ["zhihu.com"] }, home);
    const again = requestAuthorization("agent2", [], home);
    assert.equal(again.status, "valid", "valid credential short-circuits the flow");
    assert.equal(again.binding?.daysLeft === null || (again.binding?.daysLeft ?? 0) > 29, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: expired credential re-enters the flow; approval replaces it", () => {
  const home = tempHome();
  try {
    // grant, then force the credential into the past
    approveAuthorization("agent3", { days: 7, domains: ["github.com"] }, home);
    const policy = loadPolicy(join(home, "policy.json"));
    const entry = policy.tokens.find((t) => t.name === "agent3");
    assert.ok(entry);
    savePolicy(normalizePolicy({ ...policy, tokens: [{ ...entry, expiresAt: new Date(Date.now() - 1000).toISOString() }] }), join(home, "policy.json"));

    const r = requestAuthorization("agent3", [], home);
    assert.equal(r.status, "expired", "expired -> must re-authorize");
    assert.ok(r.code !== undefined, "a fresh pending request is registered");

    // status reports expiry
    const st = authorizationStatus("agent3", home);
    assert.equal(st?.expired, true);

    // re-approval replaces the credential: new hash, new window
    const oldHash = entry.tokenHash;
    const grant = approveAuthorization("agent3", { days: 30, domains: ["github.com"] }, home);
    const policy2 = loadPolicy(join(home, "policy.json"));
    const entry2 = policy2.tokens.find((t) => t.name === "agent3");
    assert.ok(entry2);
    assert.notEqual(entry2.tokenHash, oldHash, "old credential invalidated");
    assert.equal((grant.binding.daysLeft ?? 0) > 29, true);
    assert.equal(authorizationStatus("agent3", home)?.expired, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: revoke kills the credential and the token file immediately", () => {
  const home = tempHome();
  try {
    approveAuthorization("agent4", { days: 7, domains: ["github.com"] }, home);
    const tFile = agentTokenFile("agent4", home);
    assert.ok(existsSync(tFile));
    const r = revokeAuthorization("agent4", home);
    assert.equal(r.revoked, true);
    assert.equal(existsSync(tFile), false);
    assert.equal(authorizationStatus("agent4", home), null);
    const again = revokeAuthorization("agent4", home);
    assert.equal(again.revoked, false, "second revoke is a no-op");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: approval without any domains (and without a pending request) fails loudly", () => {
  const home = tempHome();
  try {
    assert.throws(
      () => approveAuthorization("agent5", { days: 7 }, home),
      (err: unknown) => err instanceof Error && err.message.includes("no domains"),
    );
    // a pending request carrying domains satisfies approval
    requestAuthorization("agent5", ["example.com"], home);
    const grant = approveAuthorization("agent5", { days: 3 }, home);
    assert.deepEqual(grant.binding.domains, ["example.com"], "domains inherited from the pending request");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: listAuthorizations reports bindings and pending requests", () => {
  const home = tempHome();
  try {
    seedPolicy(home);
    approveAuthorization("b1", { days: 7, domains: ["a.com"] }, home);
    requestAuthorization("b2", ["b.com"], home);
    const all = listAuthorizations(home);
    assert.equal(all.bindings.some((b) => b.agent === "b1" && !b.expired), true);
    assert.equal(all.pending.some((p) => p.agent === "b2" && p.domains.includes("b.com")), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("authorize: invalid agent names are rejected everywhere", () => {
  const home = tempHome();
  try {
    for (const bad of ["", "evil name", "a:b", "../escape"]) {
      assert.throws(() => requestAuthorization(bad, [], home), Error);
      assert.throws(() => approveAuthorization(bad, { days: 7, domains: ["x.com"] }, home), Error);
      assert.throws(() => revokeAuthorization(bad, home), Error);
    }
    // path traversal must not escape the authorize directory
    assert.throws(() => requestAuthorization("../escape", [], home), Error);
    assert.equal(existsSync(join(home, "authorize")), false, "no pending dir created for bad names");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
