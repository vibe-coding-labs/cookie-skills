/**
 * Signed anchor for the audit hash chain.
 *
 * The chain in audit.ts catches in-place edits and holes in the middle, but a
 * process that can rewrite the file can also truncate the whole log and
 * recompute every hash — the result is internally consistent and verify()
 * would call it clean. That is the one gap this module closes: the tip of the
 * chain (first hash, last hash, count) is signed with an HMAC key that lives
 * in the workspace (0600, never printed — only its fingerprint is), so a
 * rewritten chain no longer matches the signature.
 *
 * The signed prefix is kept intact even as the log grows: the anchor pins the
 * first hash (head) and the hash at the signed position (tail). Later appends
 * therefore only "advance" the anchor when it is re-signed, and a chain that
 * grew legitimately still verifies against its anchor. `audit anchor export`
 * writes a witness file with the same facts that can be checked offline
 * (`audit anchor compare <file>`) — it carries hashes and counts only, never
 * audit records, URLs or cookie material.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AuditLog, type ChainSummary } from "./audit.ts";
import { atomicWriteJson, atomicWriteText, workspaceLayout, type WorkspaceLayout } from "./workspace.ts";

export const ANCHOR_VERSION = 1;

export interface AnchorFile {
  version: number;
  signedAt: string;
  /** sha256 hash of the first hashed audit record */
  head: string;
  /** sha256 hash of the last hashed record at signing time */
  tail: string;
  /** number of hashed records signed (the length of the signed prefix) */
  count: number;
  /** HMAC-SHA256(key, "version\nsignedAt\nhead\ntail\ncount") hex */
  sig: string;
}

export interface WitnessFile {
  version: number;
  exportedAt: string;
  head: string;
  tail: string;
  count: number;
}

export interface AnchorStatus {
  version: typeof ANCHOR_VERSION;
  /** anchor file present and parseable */
  signed: boolean;
  signedAt?: string;
  head?: string;
  tail?: string;
  count?: number;
  /** HMAC fingerprint of the key (12 hex) when the key exists */
  keyFingerprint: string | null;
  keyPresent: boolean;
  /** cross-check verdict of local chain against the imported witness, if any */
  witness: CompareVerdict | null;
  /** cross-check verdict of local chain against the anchor */
  chain: AnchorVerdict;
}

export interface AnchorVerdict {
  ok: boolean;
  /** "unsigned" = no anchor yet; everything else means an anchor exists */
  status:
    | "ok"
    | "unsigned"
    | "head-mismatch"
    | "tail-mismatch"
    | "count-short"
    | "count-mismatch"
    | "key-missing"
    | "key-replaced"
    | "sig-mismatch"
    | "anchor-corrupt";
  reason?: string;
}

export interface CompareVerdict {
  ok: boolean;
  status: "ok" | "head-mismatch" | "tail-mismatch" | "count-mismatch" | "witness-corrupt";
  reason?: string;
}

// ---------- key handling ----------

/** Key file, mode 0600; created on first use with 32 random bytes. */
export function ensureAnchorKey(layout: WorkspaceLayout = workspaceLayout()): Buffer {
  if (existsSync(layout.auditAnchorKey)) {
    const text = readFileSync(layout.auditAnchorKey, "utf8").trim();
    if (text === "") throw new Error(`anchor key file ${layout.auditAnchorKey} is empty — restore it from a backup or re-sign with a fresh key`);
    return decodeKey(text);
  }
  const raw = randomBytes(32);
  atomicWriteText(layout.auditAnchorKey, raw.toString("base64") + "\n", 0o600);
  return raw;
}

function decodeKey(text: string): Buffer {
  const raw = Buffer.from(text, "base64");
  if (raw.length !== 32) throw new Error(`anchor key is malformed (expected 32 bytes, found ${raw.length}) — the key file was edited or truncated`);
  return raw;
}

/** Read the key if present; null when missing (verify reports that loudly). */
export function loadAnchorKey(layout: WorkspaceLayout = workspaceLayout()): Buffer | null {
  if (!existsSync(layout.auditAnchorKey)) return null;
  try {
    return decodeKey(readFileSync(layout.auditAnchorKey, "utf8").trim());
  } catch {
    return null;
  }
}

/** 12-hex HMAC fingerprint of the key — safe to print, never the key itself. */
export function anchorKeyFingerprint(layout: WorkspaceLayout = workspaceLayout()): string | null {
  const key = loadAnchorKey(layout);
  if (key === null) return null;
  return createHmac("sha256", key).update("audit-anchor-key-fingerprint").digest("hex").slice(0, 12);
}

function signFact(key: Buffer, fact: { version: number; signedAt: string; head: string; tail: string; count: number }): string {
  return createHmac("sha256", key)
    .update(`${fact.version}\n${fact.signedAt}\n${fact.head}\n${fact.tail}\n${fact.count}`, "utf8")
    .digest("hex");
}

// ---------- anchor file ----------

export function readAnchorFile(layout: WorkspaceLayout = workspaceLayout()): AnchorFile | null {
  if (!existsSync(layout.auditAnchor)) return null;
  try {
    const parsed = JSON.parse(readFileSync(layout.auditAnchor, "utf8")) as AnchorFile;
    if (typeof parsed.head !== "string" || typeof parsed.tail !== "string" || typeof parsed.count !== "number" || typeof parsed.sig !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Sign the current chain tip. Refuses on an empty chain (nothing to anchor). */
export function signAnchor(layout: WorkspaceLayout = workspaceLayout(), chain: ChainSummary = new AuditLog({ file: layout.auditLog }).summary()): AnchorFile {
  if (chain.count === 0) throw new Error("audit log has no hashed records yet — nothing to anchor (run a command that audits first)");
  const key = ensureAnchorKey(layout);
  const file: AnchorFile = {
    version: ANCHOR_VERSION,
    signedAt: new Date().toISOString(),
    head: chain.head,
    tail: chain.tail,
    count: chain.count,
    sig: "",
  };
  file.sig = signFact(key, file);
  atomicWriteJson(layout.auditAnchor, file, 0o600);
  return file;
}

// ---------- verification ----------

/**
 * Cross-check the local chain against the signed anchor.
 *
 * - unsigned: no anchor yet (not an error; verification of a brand-new log)
 * - count-short: the log holds fewer hashed records than were signed — history
 *   was deleted after signing
 * - tail-mismatch / head-mismatch: the signed prefix no longer matches — the
 *   log was rewritten (truncated and re-hashed) or spliced
 * - key-missing / key-replaced / sig-mismatch: the anchor cannot be trusted
 *   because the key that signed it is gone or was swapped
 */
export function verifyAnchor(
  layout: WorkspaceLayout = workspaceLayout(),
  log: AuditLog = new AuditLog({ file: layout.auditLog }),
): AnchorVerdict {
  const anchor = readAnchorFile(layout);
  if (anchor === null) {
    return existsSync(layout.auditAnchor)
      ? { ok: false, status: "anchor-corrupt", reason: "anchor file exists but is unreadable — it was modified or truncated" }
      : { ok: true, status: "unsigned", reason: "no signed anchor yet — run `audit anchor sign` after a known-good state" };
  }

  const key = loadAnchorKey(layout);
  if (key === null) {
    return { ok: false, status: existsSync(layout.auditAnchorKey) ? "key-replaced" : "key-missing", reason: `anchor key ${existsSync(layout.auditAnchorKey) ? "is malformed" : "is missing"} — the chain tip cannot be trusted; restore the key from a backup` };
  }
  const expectedSig = signFact(key, anchor);
  const a = Buffer.from(expectedSig, "utf8");
  const b = Buffer.from(anchor.sig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, status: "sig-mismatch", reason: "anchor signature does not verify under the current key — the anchor was edited or signed by a different (replaced) key" };
  }

  const chain = log.summary();
  if (chain.count < anchor.count) {
    return { ok: false, status: "count-short", reason: `anchor signed ${anchor.count} records but the log now holds ${chain.count} hashed records — history was deleted after signing` };
  }
  if (anchor.count === 0 || chain.head !== anchor.head) {
    return { ok: false, status: "head-mismatch", reason: `anchor head=${anchor.head || "(empty)"} but the log now starts at ${chain.head || "(empty)"} — the chain was rewritten from the beginning` };
  }
  const atSignedTail = anchor.count === chain.count ? chain.tail : log.hashAt(anchor.count);
  if (atSignedTail !== anchor.tail) {
    return { ok: false, status: "tail-mismatch", reason: `anchor tail at record ${anchor.count} is ${anchor.tail} but the log now holds ${atSignedTail || "(none)"} — records up to the signed tail were rewritten` };
  }
  return { ok: true, status: "ok" };
}

// ---------- witness (external export / import) ----------

export function buildWitness(layout: WorkspaceLayout = workspaceLayout(), log: AuditLog = new AuditLog({ file: layout.auditLog })): WitnessFile {
  const chain = log.summary();
  if (chain.count === 0) throw new Error("audit log has no hashed records yet — nothing to witness");
  return { version: ANCHOR_VERSION, exportedAt: new Date().toISOString(), head: chain.head, tail: chain.tail, count: chain.count };
}

/** Compare a witness against the local chain (no key needed — hashes only). */
export function compareWitness(witness: WitnessFile, layout: WorkspaceLayout = workspaceLayout(), log: AuditLog = new AuditLog({ file: layout.auditLog })): CompareVerdict {
  if (typeof witness.head !== "string" || typeof witness.tail !== "string" || typeof witness.count !== "number") {
    return { ok: false, status: "witness-corrupt", reason: "witness file is missing head/tail/count" };
  }
  const chain = log.summary();
  if (chain.count < witness.count) {
    return { ok: false, status: "count-mismatch", reason: `witness holds ${witness.count} records, the log only ${chain.count} — records were deleted` };
  }
  if (chain.head !== witness.head) {
    return { ok: false, status: "head-mismatch", reason: `witness head=${witness.head} but the log starts at ${chain.head} — the chain was rewritten` };
  }
  const atWitnessTail = witness.count === chain.count ? chain.tail : log.hashAt(witness.count);
  if (atWitnessTail !== witness.tail) {
    return { ok: false, status: "tail-mismatch", reason: `witness tail at record ${witness.count} is ${witness.tail}, the log holds ${atWitnessTail || "(none)"}` };
  }
  return { ok: true, status: "ok" };
}

export function readWitnessFile(path: string): WitnessFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`witness file ${path} is unreadable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const w = parsed as WitnessFile;
  if (typeof w.head !== "string" || typeof w.tail !== "string" || typeof w.count !== "number") {
    throw new Error(`witness file ${path} is not a read-cookies witness (missing head/tail/count)`);
  }
  return w;
}

/** Export a witness to `path` (0600) — hashes + counts only, no audit records. */
export function exportWitness(path: string, layout: WorkspaceLayout = workspaceLayout(), log: AuditLog = new AuditLog({ file: layout.auditLog })): WitnessFile {
  const witness = buildWitness(layout, log);
  mkdirParents(path);
  writeFileSync(path, JSON.stringify(witness, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return witness;
}

/** Import an external witness into the workspace so later verifies cross-check it. */
export function importWitness(path: string, layout: WorkspaceLayout = workspaceLayout()): WitnessFile {
  const witness = readWitnessFile(path);
  atomicWriteJson(layout.auditWitness, witness, 0o600);
  return witness;
}

/** The workspace's own imported witness, if any. */
export function readStoredWitness(layout: WorkspaceLayout = workspaceLayout()): WitnessFile | null {
  if (!existsSync(layout.auditWitness)) return null;
  try {
    const parsed = JSON.parse(readFileSync(layout.auditWitness, "utf8")) as WitnessFile;
    if (typeof parsed.head !== "string" || typeof parsed.tail !== "string" || typeof parsed.count !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Verify local chain against the stored witness (tolerated: none imported). */
export function verifyStoredWitness(layout: WorkspaceLayout = workspaceLayout(), log: AuditLog = new AuditLog({ file: layout.auditLog })): CompareVerdict | null {
  const witness = readStoredWitness(layout);
  if (witness === null) return null;
  return compareWitness(witness, layout, log);
}

function mkdirParents(path: string): void {
  // mode 0700 on creation; existing dirs are left as they are
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}

/** One-shot status for `audit anchor status` and `audit verify --anchor`. */
export function anchorStatus(layout: WorkspaceLayout = workspaceLayout(), log: AuditLog = new AuditLog({ file: layout.auditLog })): AnchorStatus {
  const anchor = readAnchorFile(layout);
  return {
    version: ANCHOR_VERSION,
    signed: anchor !== null,
    signedAt: anchor?.signedAt,
    head: anchor?.head,
    tail: anchor?.tail,
    count: anchor?.count,
    keyPresent: existsSync(layout.auditAnchorKey),
    keyFingerprint: anchorKeyFingerprint(layout),
    witness: verifyStoredWitness(layout, log),
    chain: verifyAnchor(layout, log),
  };
}

/** Stat helper used by tests and storage verify: is the key file 0600? */
export function anchorKeyMode(layout: WorkspaceLayout = workspaceLayout()): number | null {
  try {
    return statSync(layout.auditAnchorKey).mode & 0o777;
  } catch {
    return null;
  }
}
