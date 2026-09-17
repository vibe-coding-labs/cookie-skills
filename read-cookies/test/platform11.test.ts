import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { startServer } from "../src/server.ts";
import { loadPolicy, savePolicy, hashToken, normalizePolicy } from "../src/policy.ts";
import {
  requestAuthorization,
  approveAuthorization,
  previewApproval,
  renderGrantSummary,
  pruneExpired,
} from "../src/authorize.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch11-"));
}

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

function runCli(args: string[], home: string): { status: number; out: string; err: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, READ_COOKIES_HOME: home },
    timeout: 60_000,
  });
  return { status: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

// ---------- preview + code binding ----------

test("previewApproval: pure view of the pending request before any grant", () => {
  const home = tempHome();
  try {
    requestAuthorization("agentA", ["github.com", "api.github.com"], home);
    const p = previewApproval("agentA", { days: 7 }, home);
    assert.equal(p.agent, "agentA");
    assert.ok(p.pendingCode !== null && /^[0-9a-f]{6}$/.test(p.pendingCode));
    assert.deepEqual(p.domains, ["github.com", "api.github.com"], "domains inherited from the pending request");
    assert.equal(p.replacesExisting, false);
    const summary = renderGrantSummary(p);
    assert.ok(summary.includes("agentA"));
    assert.ok(summary.includes("7 days"));
    assert.ok(summary.includes(p.pendingCode ?? ""));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("previewApproval: flags an existing credential that approval will replace", () => {
  const home = tempHome();
  try {
    approveAuthorization("agentB", { days: 1, domains: ["a.com"] }, home);
    const p = previewApproval("agentB", { days: 30 }, home);
    assert.equal(p.replacesExisting, true);
    assert.ok(p.existingExpiresAt !== null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("approve: --code must match the pending request's id", () => {
  const home = tempHome();
  try {
    const req = requestAuthorization("agentC", ["github.com"], home);
    const wrong = { days: 7, domains: ["github.com"], expectedCode: "000000" };
    assert.throws(
      () => approveAuthorization("agentC", wrong, home),
      (err: unknown) => err instanceof Error && err.message.includes("does not match"),
    );
    assert.equal(loadPolicy(join(home, "policy.json")).tokens.length, 0, "mismatch grants nothing");
    // the correct code (as the agent displayed it) approves fine
    const ok = approveAuthorization("agentC", { days: 7, domains: ["github.com"], expectedCode: req.code }, home);
    assert.equal(ok.binding.agent, "agentC");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- the confirmation gate (CLI, non-TTY) ----------

test("cli approve: refuses to grant in a non-interactive session without --yes", () => {
  const home = tempHome();
  try {
    requestAuthorization("agentD", ["github.com"], home);
    const r = runCli(["authorize", "approve", "agentD", "--days", "7"], home);
    assert.equal(r.status, 2, "usage error exit");
    assert.ok(r.err.includes("non-interactive"), "error explains why");
    assert.equal(loadPolicy(join(home, "policy.json")).tokens.length, 0, "nothing granted without confirmation");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli approve: --yes confirms and grants; the summary is shown first", () => {
  const home = tempHome();
  try {
    const req = requestAuthorization("agentE", ["github.com"], home);
    const r = runCli(["authorize", "approve", "agentE", "--days", "30", "--code", req.code ?? "", "--max-cookies", "5", "--yes"], home);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.includes("agentE"), "summary shows the agent");
    assert.ok(r.out.includes("30 days"), "summary shows validity");
    const tokens = loadPolicy(join(home, "policy.json")).tokens;
    assert.equal(tokens.length, 1);
    assert.equal(tokens[0]?.maxCookies, 5);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli approve: wrong --code exits non-zero and grants nothing", () => {
  const home = tempHome();
  try {
    requestAuthorization("agentF", ["github.com"], home);
    const r = runCli(["authorize", "approve", "agentF", "--days", "7", "--code", "ffffff", "--yes"], home);
    assert.equal(r.status, 1, "grant refused");
    assert.ok(r.err.includes("does not match"));
    assert.equal(loadPolicy(join(home, "policy.json")).tokens.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- prune ----------

test("pruneExpired: removes only expired credentials, keeps valid and no-expiry ones", () => {
  const home = tempHome();
  try {
    approveAuthorization("gone", { days: 7, domains: ["a.com"] }, home);
    approveAuthorization("stays", { days: 7, domains: ["b.com"] }, home);
    // force 'gone' into the past + add a no-expiry manual token
    const policy = loadPolicy(join(home, "policy.json"));
    const tokens = policy.tokens.map((t) => t.name === "gone"
      ? { ...t, expiresAt: new Date(Date.now() - 1000).toISOString() }
      : t);
    tokens.push({ name: "manual", tokenHash: hashToken("manual-token"), domains: ["c.com"], expiresAt: null });
    savePolicy(normalizePolicy({ ...policy, tokens }), join(home, "policy.json"));

    const { pruned } = pruneExpired(home);
    assert.deepEqual(pruned, ["gone"]);
    const after = loadPolicy(join(home, "policy.json")).tokens.map((t) => t.name).sort();
    assert.deepEqual(after, ["manual", "stays"], "valid and manual tokens survive");
    assert.equal(pruneExpired(home).pruned.length, 0, "second prune is a no-op");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- daemon hints aligned with the flow ----------

test("daemon: expired credential 403 carries a re-authorization hint; unknown token 401 points at the flow", async () => {
  const home = tempHome();
  try {
    const policy = normalizePolicy({
      version: 1, default: "allow", deny: [], allow: [],
      tokens: [{ name: "stale", tokenHash: hashToken("stale-token-0123456789"), domains: ["github.com"], expiresAt: new Date(Date.now() - 60_000).toISOString() }],
    });
    savePolicy(policy, join(home, "policy.json"));
    const server = await startServer({
      port: 0,
      token: "admin-token-batch11-012345",
      policyFile: join(home, "policy.json"),
      gather: async () => ({ entries: [] }),
    });
    try {
      const call = (token: string): Promise<Response> =>
        fetch(`http://127.0.0.1:${server.port}/v1/request`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ url: "https://github.com/x" }),
        });

      const expired = await call("stale-token-0123456789");
      assert.equal(expired.status, 403);
      const expiredBody = await expired.json() as { error: string; hint?: string };
      assert.ok(expiredBody.error.includes("expired"));
      assert.ok(expiredBody.hint?.includes("authorize approve stale") ?? false, "hint names the re-authorization command");

      const noAuth = await fetch(`http://127.0.0.1:${server.port}/v1/request`, { method: "POST" });
      assert.equal(noAuth.status, 401);
      const noAuthBody = await noAuth.json() as { error: string };
      assert.ok(noAuthBody.error.includes("authorize request"), "401 points agents at the authorize flow");
    } finally {
      await server.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("cli: authorize prune removes expired credentials end to end", () => {
  const home = tempHome();
  try {
    approveAuthorization("old-agent", { days: 7, domains: ["a.com"] }, home);
    const policy = loadPolicy(join(home, "policy.json"));
    savePolicy(normalizePolicy({
      ...policy,
      tokens: policy.tokens.map((t) => t.name === "old-agent"
        ? { ...t, expiresAt: new Date(Date.now() - 1000).toISOString() }
        : t),
    }), join(home, "policy.json"));
    const r = runCli(["authorize", "prune"], home);
    assert.equal(r.status, 0);
    assert.ok(r.out.includes("old-agent"));
    assert.equal(existsSync(join(home, "agents", "old-agent.token")), true, "prune leaves the token file alone (revocation is revoke's job)");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
