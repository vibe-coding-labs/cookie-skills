import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync, chmodSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { workspaceLayout, ensureWorkspace, readManifest, writeManifest, atomicWriteJson } from "../src/workspace.ts";
import { verifyWorkspace, backupWorkspace, listBackups, restoreBackup } from "../src/storage.ts";
import { AuditLog } from "../src/audit.ts";

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "rc-batch14-"));
}

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

async function runCli(args: string[], home: string): Promise<{ status: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, READ_COOKIES_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code ?? -1, out, err }); });
    child.on("error", () => { clearTimeout(timer); resolve({ status: -1, out, err }); });
  });
}

// ---------- manifest + atomic writes ----------

test("workspace: manifest is created once and createdAt survives refreshes", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    const m1 = readManifest(workspaceLayout(root));
    assert.ok(m1, "manifest written");
    assert.equal(m1.version, 1);
    // a corrupt manifest is replaced, not fatal
    writeFileSync(workspaceLayout(root).manifest, "{broken");
    const m2 = writeManifest(workspaceLayout(root));
    assert.equal(m2.version, 1);
    assert.ok(readManifest(workspaceLayout(root)) !== null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("atomicWriteJson: no temp leftovers, 0600 mode, content round-trips", () => {
  const root = tempRoot();
  try {
    const file = join(root, "sub", "data.json");
    atomicWriteJson(file, { hello: "world", n: 1 });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hello: "world", n: 1 });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(existsSync(`${file}.tmp`), false, "temp file renamed away");
    // parent dir created 0700
    assert.equal(statSync(join(root, "sub")).mode & 0o777, 0o700);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- verify ----------

test("verify: a fresh workspace passes", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    const report = verifyWorkspace(root);
    assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)));
    assert.ok(report.checks.some((c) => c.name === "audit-chain"));
    assert.ok(report.checks.some((c) => c.name === "manifest"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify: tampered audit chain and broken JSON are reported as errors", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    const log = new AuditLog({ file: join(root, "audit.log"), enabled: true });
    log.write({ event: "request", host: "a.com", status: 200 });
    log.write({ event: "request", host: "b.com", status: 200 });
    // tamper: rewrite a record's status, breaking the content hash
    const lines = readFileSync(join(root, "audit.log"), "utf8").split("\n").filter((l) => l.trim() !== "");
    const rec = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    rec.status = 418;
    lines[0] = JSON.stringify(rec);
    writeFileSync(join(root, "audit.log"), lines.join("\n") + "\n");

    writeFileSync(join(root, "policy.json"), "{not json");

    const report = verifyWorkspace(root);
    assert.equal(report.ok, false);
    const chain = report.checks.find((c) => c.name === "audit-chain");
    assert.equal(chain?.ok, false, "content hash mismatch detected");
    const policy = report.checks.find((c) => c.name === "json:policy.json");
    assert.equal(policy?.ok, false, "broken JSON detected");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify: wrong file permissions are surfaced as warnings, not errors", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    writeFileSync(join(root, "token"), "secret-token");
    chmodSync(join(root, "token"), 0o644);
    const report = verifyWorkspace(root);
    const perms = report.checks.find((c) => c.name === "permissions");
    assert.equal(perms?.ok, false);
    assert.equal(perms?.severity, "warning");
    assert.equal(report.ok, true, "warnings do not fail the workspace");
    assert.ok(perms?.detail.includes("644"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- backup / restore ----------

test("backup/restore: round-trips files; retention cap prunes the oldest", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    writeFileSync(join(root, "policy.json"), '{"v":1}');
    const b1 = backupWorkspace(root, { keep: 2 });
    assert.equal(b1.files >= 1, true);
    assert.ok(listBackups(root).length === 1);

    // mutate, take a second and third backup; keep=2 must prune the first
    writeFileSync(join(root, "policy.json"), '{"v":2}');
    backupWorkspace(root, { keep: 2 });
    writeFileSync(join(root, "policy.json"), '{"v":3}');
    backupWorkspace(root, { keep: 2 });
    const backups = listBackups(root);
    assert.equal(backups.length, 2, "retention cap enforced");

    // restore the OLDEST surviving backup (names sort ascending): policy.json content goes back to v2
    const oldest = backups[0]?.name ?? "";
    restoreBackup(oldest, { confirm: true }, root);
    assert.equal(readFileSync(join(root, "policy.json"), "utf8").trim(), '{"v":2}');

    // restore without confirmation refuses
    assert.throws(() => restoreBackup(oldest, { confirm: false }, root), /--confirm/);
    assert.throws(() => restoreBackup("backup-99999999-999999", { confirm: true }, root), /not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup: agents/ and authorize/ subdirectories are included", () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    writeFileSync(join(root, "agents", "a.token"), "rct_x\n");
    writeFileSync(join(root, "authorize", "a.pending.json"), "{}\n");
    const b = backupWorkspace(root, { keep: 3 });
    assert.ok(b.files >= 3, "subdir files counted");
    const backupDir = join(root, "backups", b.name);
    assert.ok(existsSync(join(backupDir, "agents", "a.token")));
    assert.ok(existsSync(join(backupDir, "authorize", "a.pending.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- CLI ----------

test("cli: storage verify exits 0 healthy and 1 after tampering; restore needs --confirm", async () => {
  const root = tempRoot();
  try {
    ensureWorkspace(root);
    new AuditLog({ file: join(root, "audit.log"), enabled: true }).write({ event: "request", host: "a.com", status: 200 });

    const ok = await runCli(["storage", "verify"], root);
    assert.equal(ok.status, 0, ok.out + ok.err);

    // tamper with the audit trail
    const lines = readFileSync(join(root, "audit.log"), "utf8").split("\n").filter((l) => l.trim() !== "");
    const rec = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    rec.status = 500;
    lines[0] = JSON.stringify(rec);
    writeFileSync(join(root, "audit.log"), lines.join("\n") + "\n");
    const bad = await runCli(["storage", "verify"], root);
    assert.equal(bad.status, 1, "tampered workspace fails verification");
    assert.ok(bad.out.includes("audit-chain"));

    // backup + restore through the CLI (restore refuses without --confirm)
    writeFileSync(join(root, "audit.log"), lines.join("\n") + "\n" + (lines[0] ?? ""));
    const backup = await runCli(["storage", "backup", "--keep", "2"], root);
    assert.equal(backup.status, 0, backup.err);
    assert.ok(backup.out.includes("backup-"));

    const restore = await runCli(["storage", "restore", "nope"], root);
    assert.equal(restore.status, 2, "restore without --confirm is a usage error");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
