/**
 * T2 — audit integrity closure: signed anchor + external witness.
 *
 * The JSONL hash chain (audit.ts) catches in-place edits and holes in the
 * middle. The one thing it cannot catch is a rewrite of the WHOLE log
 * (truncate, then recompute every hash from scratch): the result is
 * internally consistent and verify() would call it clean. This suite pins
 * that gap shut: an HMAC-signed anchor (key 0600 in the workspace, only its
 * fingerprint printed) and an offline witness file carry the chain
 * head / tail / count, so a rebuilt chain no longer matches.
 *
 * Acceptance covered here (T2):
 *   #1 verify reports the anchor mismatch after the chain is rebuilt
 *   #2 export produces a witness with head/tail/count, mode 0600, no audit records
 *   #3 import/compare decide "consistent / inconsistent" correctly
 *   #4 a missing or replaced anchor key makes verify FAIL instead of pass
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { AuditLog } from "../src/audit.ts";
import { anchorStatus, compareWitness, exportWitness, importWitness, readWitnessFile, signAnchor, verifyAnchor } from "../src/auditAnchor.ts";
import { verifyWorkspace } from "../src/storage.ts";
import { workspaceLayout } from "../src/workspace.ts";

const CLI = join(import.meta.dirname, "..", "src", "cli.ts");

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "rc-anchor-"));
}

function runCli(args: string[], home: string): Promise<{ status: number; out: string; err: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, READ_COOKIES_HOME: home };
  delete env.READ_COOKIES_POLICY_FILE;
  delete env.READ_COOKIES_TOKEN_FILE;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => { clearTimeout(timer); resolve({ status: code ?? -1, out, err }); });
    child.on("error", () => { clearTimeout(timer); resolve({ status: -1, out, err }); });
  });
}

/** Seed a short but real chain (3 hashed records) in `root`. */
function seedChain(root: string, hosts = ["a.example", "b.example", "c.example"]): void {
  const log = new AuditLog({ file: join(root, "audit.log"), enabled: true });
  for (const host of hosts) log.write({ event: "request", host, status: 200 });
}

/**
 * Rebuild the whole chain from scratch (what a same-user attacker does after
 * truncating the log): chain-internal verify stays green, only the anchor
 * can notice.
 */
function rebuildChain(root: string, hosts = ["evil.example", "rewritten.example"]): void {
  writeFileSync(join(root, "audit.log"), "");
  seedChain(root, hosts);
}

// ---------- #1 + #4: verify vs anchor ----------

test("anchor: a fully rebuilt chain still passes chain verify but FAILS the signed anchor", () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const layout = workspaceLayout(root);
    const anchor = signAnchor(layout);
    assert.equal(anchor.count, 3, "anchor signs the current chain tip");

    // sanity: untouched chain agrees
    assert.equal(verifyAnchor(layout).status, "ok");
    const anchoredFirst = readFileSync(layout.auditLog, "utf8").split("\n").filter((l) => l.trim() !== "")[0] as string;

    rebuildChain(root);
    const log = new AuditLog({ file: layout.auditLog, enabled: true });
    assert.equal(log.verify().ok, true, "rebuilt chain is internally consistent — the gap this task closes");
    assert.equal(log.summary().count, 2);

    const verdict = verifyAnchor(layout, log);
    assert.equal(verdict.ok, false, "the anchor must reject the rebuilt chain");
    assert.equal(verdict.status, "count-short", "fewer signed records than signed");
    assert.ok((verdict.reason ?? "").includes("history was deleted"), verdict.reason);

    // same record count, different contents → head mismatch (the whole
    // history was replaced, so even the first hash changed)
    const layout2 = workspaceLayout(root);
    rebuildChain(root, ["evil.example", "rewritten.example", "third.example"]);
    const log2 = new AuditLog({ file: layout2.auditLog, enabled: true });
    assert.equal(log2.verify().ok, true);
    const again = verifyAnchor(layout2, log2);
    assert.equal(again.ok, false);
    assert.equal(again.status, "head-mismatch");

    // first record kept (the anchored head intact), tail rewritten from it →
    // head still matches, tail mismatch proves the signed prefix was rewritten
    const rehash = new AuditLog({ file: join(root, "audit.log"), enabled: true });
    writeFileSync(join(root, "audit.log"), anchoredFirst + "\n");
    rehash.write({ event: "request", host: "forged.example", status: 200 });
    rehash.write({ event: "request", host: "forged.example", status: 201 });
    rehash.write({ event: "request", host: "forged.example", status: 202 });
    assert.equal(rehash.verify().ok, true, "rebuilt tail is self-consistent");
    const tailVerdict = verifyAnchor(layout2, rehash);
    assert.equal(tailVerdict.ok, false);
    assert.equal(tailVerdict.status, "tail-mismatch", tailVerdict.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("anchor: missing or replaced key makes verification fail loudly (cli exit 1)", async () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const layout = workspaceLayout(root);
    signAnchor(layout);
    assert.equal(statSync(layout.auditAnchorKey).mode & 0o777, 0o600, "anchor key is private");

    // missing key
    const saved = readFileSync(layout.auditAnchorKey);
    rmSync(layout.auditAnchorKey);
    assert.equal(verifyAnchor(layout).status, "key-missing");
    const missing = await runCli(["audit", "verify"], root);
    assert.equal(missing.status, 1, "cli must exit 1, not silently pass");
    const missingJson = JSON.parse(missing.out) as { anchor: { ok: boolean; status: string } };
    assert.equal(missingJson.anchor.ok, false);
    assert.equal(missingJson.anchor.status, "key-missing");

    // replaced key (a fresh, well-formed key that never signed anything)
    const other = Buffer.alloc(32, 0x42);
    writeFileSync(layout.auditAnchorKey, other.toString("base64") + "\n", { mode: 0o600 });
    chmodSync(layout.auditAnchorKey, 0o600);
    const replaced = verifyAnchor(layout);
    assert.equal(replaced.ok, false);
    assert.equal(replaced.status, "sig-mismatch", "signature under a different key must not verify");

    // malformed key
    writeFileSync(layout.auditAnchorKey, "not-a-key", { mode: 0o600 });
    assert.equal(verifyAnchor(layout).status, "key-replaced");

    // restore → back to green
    writeFileSync(layout.auditAnchorKey, saved, { mode: 0o600 });
    assert.equal(verifyAnchor(layout).status, "ok");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("anchor: signing refuses an empty chain; appends after signing keep the anchor valid", () => {
  const root = tempRoot();
  try {
    const layout = workspaceLayout(root);
    assert.throws(() => signAnchor(layout), /no hashed records/);
    seedChain(root, ["a.example"]);
    const anchor = signAnchor(layout);
    // legitimate growth: the signed prefix stays identical, so it still verifies
    seedChain(root, ["b.example", "c.example"]);
    assert.equal(verifyAnchor(layout).status, "ok", "grown chain still matches the signed prefix");
    assert.equal(anchor.count, 1);
    // deleting the FIRST signed record changes the head → anchor fails;
    // deleting records AFTER the signed prefix is undetectable by design,
    // but the chain itself reports the hole (prev linkage)
    const lines = readFileSync(layout.auditLog, "utf8").split("\n").filter((l) => l.trim() !== "");
    writeFileSync(layout.auditLog, lines.slice(1).join("\n") + "\n");
    assert.equal(verifyAnchor(layout).status, "head-mismatch", "dropping the anchored head is caught");
    seedChain(root, ["d.example"]);
    const log = new AuditLog({ file: layout.auditLog, enabled: true });
    const hole = readFileSync(layout.auditLog, "utf8").split("\n").filter((l) => l.trim() !== "");
    writeFileSync(layout.auditLog, [hole[0], ...hole.slice(2)].join("\n") + "\n");
    assert.equal(log.verify().ok, false, "a hole after the signed prefix still breaks the chain");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- #2: witness export ----------

test("witness: export writes head/tail/count at 0600 and carries no audit records", async () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const witnessPath = join(root, "share", "witness.json");
    const w = exportWitness(witnessPath, workspaceLayout(root));
    assert.equal(statSync(witnessPath).mode & 0o777, 0o600, "witness is private (0600)");
    assert.equal(w.count, 3);
    assert.equal(w.head.length, 64);
    assert.equal(w.tail.length, 64);

    const text = readFileSync(witnessPath, "utf8");
    assert.ok(!text.includes("evil"), "witness has no audit records");
    assert.ok(!text.includes("a.example"), "witness has no host names");
    assert.ok(!text.includes("request"), "witness has no event names");
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["count", "exportedAt", "head", "tail", "version"]);
    // and no cookie/token material can be present because the source has none
    assert.ok(!/cookie|token/i.test(text), "witness file mentions no credential terms");

    // the CLI path writes the same shape
    const cliOut = join(root, "cli-witness.json");
    const r = await runCli(["audit", "anchor", "export", cliOut], root);
    assert.equal(r.status, 0, r.err + r.out);
    const cliWitness = JSON.parse(readFileSync(cliOut, "utf8")) as { count: number; head: string };
    assert.equal(cliWitness.count, 3);
    assert.equal(cliWitness.head, w.head);
    assert.equal(statSync(cliOut).mode & 0o777, 0o600);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- #3: import / compare ----------

test("witness: compare and import decide consistent vs inconsistent", async () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const layout = workspaceLayout(root);
    const witnessPath = join(root, "w1.json");
    const w = exportWitness(witnessPath, layout);

    // consistent (no rebuild yet)
    assert.equal(compareWitness(w, layout).status, "ok");
    const okCli = await runCli(["audit", "anchor", "compare", witnessPath], root);
    assert.equal(okCli.status, 0, okCli.out + okCli.err);

    // rebuild the chain → witness says inconsistent
    rebuildChain(root, ["evil.example", "rewritten.example", "third.example"]);
    const bad = compareWitness(w, layout);
    assert.equal(bad.ok, false);
    assert.equal(bad.status, "head-mismatch");
    const badCli = await runCli(["audit", "anchor", "compare", witnessPath], root);
    assert.equal(badCli.status, 1);
    assert.equal((JSON.parse(badCli.out) as { ok: boolean }).ok, false);

    // import the witness → storage verify now reports the disagreement too
    const imported = await runCli(["audit", "anchor", "import", witnessPath], root);
    assert.equal(imported.status, 0, imported.err);
    assert.ok(existsSync(layout.auditWitness));
    const report = verifyWorkspace(root);
    const wCheck = report.checks.find((c) => c.name === "audit-witness");
    assert.ok(wCheck !== undefined, "storage verify includes the witness check");
    assert.equal(wCheck?.ok, false, "an imported witness that disagrees fails the check");
    assert.equal(report.ok, false);

    // a matching witness on a matching chain is green
    rmSync(layout.auditWitness);
    const witness2 = join(root, "w2.json");
    exportWitness(witness2, layout);
    await runCli(["audit", "anchor", "import", witness2], root);
    const clean = verifyWorkspace(root);
    const cleanW = clean.checks.find((c) => c.name === "audit-witness");
    assert.equal(cleanW?.ok, true, "witness exported from the current chain matches");
    assert.equal(importWitness(witness2, layout).count, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("witness: malformed input is reported, not silently accepted", () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const bad = join(root, "bad-witness.json");
    writeFileSync(bad, "{ this is not json");
    assert.throws(() => readWitnessFile(bad), /unreadable/);
    writeFileSync(bad, JSON.stringify({ hello: "world" }));
    assert.throws(() => readWitnessFile(bad), /not a read-cookies witness/);
    // a witness claiming more records than the log holds = deletion
    const layout = workspaceLayout(root);
    assert.equal(compareWitness({ version: 1, exportedAt: "", head: "", tail: "x", count: 99 }, layout).status, "count-mismatch");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------- #4 (cont) + storage integration ----------

test("storage: verify includes audit-anchor and reports unsigned as a warning only", () => {
  const root = tempRoot();
  try {
    seedChain(root);
    const unsigned = verifyWorkspace(root);
    const a1 = unsigned.checks.find((c) => c.name === "audit-anchor");
    assert.ok(a1 !== undefined);
    assert.equal(a1?.ok, true, "unsigned is a warning, not an error");
    assert.equal(a1?.severity, "warning");

    signAnchor(workspaceLayout(root));
    const signed = verifyWorkspace(root);
    const a2 = signed.checks.find((c) => c.name === "audit-anchor");
    assert.equal(a2?.ok, true);
    assert.equal(a2?.severity, "error");
    assert.ok((a2?.detail ?? "").includes("signed 3 records"));

    // status shows fingerprint, never the key itself
    const status = anchorStatus(workspaceLayout(root));
    assert.equal(status.keyPresent, true);
    assert.equal(status.keyFingerprint?.length, 12);
    const keyBytes = readFileSync(workspaceLayout(root).auditAnchorKey, "utf8");
    assert.ok(!JSON.stringify(status).includes(keyBytes.trim()), "status never leaks the key");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
