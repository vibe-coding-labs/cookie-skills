/**
 * Portable credential store: an encrypted at-rest JSON file
 * (~/.read-cookies/store.json) holding cookies imported from other machines
 * (via `export`/`import`). Entries are an additional injection source —
 * the daemon merges them exactly like browser cookies, values never leave
 * the daemon process.
 *
 * Encryption: AES-256-GCM. The key lives in the login Keychain under
 * "read-cookies-store-key" (created on first use — one consent dialog); if
 * the Keychain is refused we fall back to a 0600 key file with a warning.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export interface StoreEntry {
  host: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expiresAt: string | null; // ISO; null = session
  importedFrom?: string;
  importedAt: string;
}

export interface EncryptedFile {
  version: 1;
  kdf: "scrypt";
  salt: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
}

const KEYCHAIN_SERVICE = "read-cookies-store-key";

/**
 * Default store path, resolved AT CALL TIME: READ_COOKIES_HOME may be set
 * after import (tests, launchd environment) — a module-load snapshot would
 * silently redirect reads/writes to the wrong home.
 */
export function defaultStoreFile(): string {
  return join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "store.json");
}

/** @deprecated snapshot at import time; prefer defaultStoreFile() */
export const STORE_FILE = defaultStoreFile();

/**
 * Named stores: the default store ("default", file store.json) is the
 * daemon's injection source; additional stores (store.<name>.json) hold
 * separate credential sets that only leave the machine via explicit export.
 */
export type StoreName = string;

export function storeFilePath(name?: StoreName): string {
  const clean = (name ?? "").trim();
  if (clean === "" || clean === "default") return defaultStoreFile();
  if (/[^A-Za-z0-9._-]/.test(clean)) {
    throw new Error(`invalid store name "${name}" (allowed: A-Za-z0-9._-)`);
  }
  return join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), `store.${clean}.json`);
}

/** All stores present on disk: default first, then named ones alphabetically. */
export function listStores(): { name: string; file: string }[] {
  const dir = process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies");
  const out: { name: string; file: string }[] = [];
  try {
    for (const f of readdirSync(dir)) {
      if (f === "store.json") out.push({ name: "default", file: join(dir, f) });
      const m = /^store\.([A-Za-z0-9._-]+)\.json$/.exec(f);
      if (m !== null && m[1] !== undefined) out.push({ name: m[1], file: join(dir, f) });
    }
  } catch {
    // no home dir yet — no stores
  }
  return out.sort((a, b) => (a.name === "default" ? -1 : b.name === "default" ? 1 : a.name.localeCompare(b.name)));
}

function keychainAccount(): string {
  return process.env.USER || process.env.LOGNAME || "read-cookies";
}

function home(): string {
  return process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies");
}

function runSecurity(args: string[]): string | null {
  try {
    return execFileSync("security", args, { timeout: 30_000, encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

/** Read (or create) the store encryption key: Keychain first, 0600 file fallback. */
export function getStoreKey(): { key: Buffer; source: "keychain" | "file" } {
  const keyFile = join(home(), "store.key");
  const envToken = process.env.READ_COOKIES_STORE_KEY;
  const viaKeychain = runSecurity(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", keychainAccount(), "-w"]);
  if (viaKeychain !== null) return { key: Buffer.from(viaKeychain, "hex"), source: "keychain" };
  if (envToken !== undefined && envToken !== "") return { key: Buffer.from(envToken, "hex"), source: "file" };
  if (existsSync(keyFile)) return { key: Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex"), source: "file" };
  const key = randomBytes(32);
  const hex = key.toString("hex");
  const saved = runSecurity(["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", keychainAccount(), "-w", hex]) !== null;
  if (!saved) {
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, hex + "\n", { mode: 0o600 });
    chmodSync(keyFile, 0o600);
  }
  return { key, source: saved ? "keychain" : "file" };
}

function deriveFileKey(masterKey: Buffer, salt: Buffer): Buffer {
  return scryptSync(masterKey, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptStore(entries: StoreEntry[], masterKey: Buffer, saltIn?: Buffer): EncryptedFile {
  const salt = saltIn ?? randomBytes(16);
  const nonce = randomBytes(12);
  const key = deriveFileKey(masterKey, salt);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(entries), "utf8"), cipher.final()]);
  return {
    version: 1,
    kdf: "scrypt",
    salt: salt.toString("base64"),
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptStore(file: EncryptedFile, masterKey: Buffer): StoreEntry[] {
  const key = deriveFileKey(masterKey, Buffer.from(file.salt, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.nonce, "base64"));
  decipher.setAuthTag(Buffer.from(file.authTag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(file.ciphertext, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as StoreEntry[];
}

/** Passphrase-based export format (scrypt + AES-256-GCM) for cross-machine transfer. */
export function encryptWithPassphrase(entries: StoreEntry[], passphrase: string): EncryptedFile {
  const salt = randomBytes(16);
  const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  return encryptStore(entries, key, salt);
}

export function decryptWithPassphrase(file: EncryptedFile, passphrase: string): StoreEntry[] {
  const key = scryptSync(passphrase, Buffer.from(file.salt, "base64"), 32, { N: 16384, r: 8, p: 1 });
  return decryptStore(file, key);
}

export function loadStore(file: string = defaultStoreFile(), masterKey?: Buffer): StoreEntry[] {
  if (!existsSync(file)) return [];
  const master = masterKey ?? getStoreKey().key;
  const raw = JSON.parse(readFileSync(file, "utf8")) as EncryptedFile;
  return decryptStore(raw, master);
}

export function saveStore(entries: StoreEntry[], file: string = defaultStoreFile(), masterKey?: Buffer): void {
  const master = masterKey ?? getStoreKey().key;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const enc = encryptStore(entries, master);
  writeFileSync(file, JSON.stringify(enc, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
}

export type MergeMode = "skip" | "replace";

/** Identity of a store entry within one store: (host, name, path). */
function sameKey(a: StoreEntry, b: StoreEntry): boolean {
  return a.host === b.host && a.name === b.name && a.path === b.path;
}

/**
 * Merge incoming entries into existing ones.
 * - "skip" (default): existing entries win — importing the same export twice
 *   is a no-op, and a stale backup cannot overwrite fresher local state.
 * - "replace": incoming entries win — deliberate refresh of the named keys.
 * Unrelated entries always pass through; counts describe what happened.
 */
export function mergeEntries(existing: StoreEntry[], incoming: StoreEntry[], mode: MergeMode): { result: StoreEntry[]; added: number; replaced: number; skipped: number } {
  const result = [...existing];
  let added = 0;
  let replaced = 0;
  let skipped = 0;
  for (const e of incoming) {
    const idx = result.findIndex((x) => sameKey(x, e));
    if (idx === -1) {
      result.push(e);
      added += 1;
    } else if (mode === "replace") {
      result[idx] = e;
      replaced += 1;
    } else {
      skipped += 1;
    }
  }
  return { result, added, replaced, skipped };
}

/** Load a store, merge incoming entries with the chosen mode, persist. */
export function importEntries(newEntries: StoreEntry[], options: { file?: string; mode?: MergeMode; masterKey?: Buffer } = {}): { added: number; replaced: number; skipped: number } {
  const file = options.file ?? defaultStoreFile();
  const mode: MergeMode = options.mode ?? "skip";
  const existing = loadStore(file, options.masterKey);
  const { result, added, replaced, skipped } = mergeEntries(existing, newEntries, mode);
  saveStore(result, file, options.masterKey);
  return { added, replaced, skipped };
}

/** Back-compat wrapper: previous behaviour was mode="replace". */
export function addEntries(newEntries: StoreEntry[], file: string = defaultStoreFile(), masterKey?: Buffer): number {
  const { added, replaced } = importEntries(newEntries, { file, mode: "replace", masterKey });
  return added + replaced;
}

/**
 * Rotate the store master key: decrypt with the CURRENT key, write a fresh
 * 32-byte key (Keychain first, 0600 file fallback), re-encrypt the store.
 * Refuses when READ_COOKIES_STORE_KEY is set — that env key would keep
 * winning over the rotated one and silently lock the store away.
 */
export function rotateStoreKey(options: { file?: string; masterKey?: Buffer; nextKey?: Buffer } = {}): { entries: number; keySource: "keychain" | "file" } {
  if (process.env.READ_COOKIES_STORE_KEY !== undefined && process.env.READ_COOKIES_STORE_KEY !== "") {
    throw new Error("rotateStoreKey refuses to run with READ_COOKIES_STORE_KEY set: the env key would override the rotated one");
  }
  const file = options.file ?? defaultStoreFile();
  const currentKey = options.masterKey ?? getStoreKey().key;
  const entries = loadStore(file, currentKey); // decrypt with the current key
  const newKey = options.nextKey ?? randomBytes(32);
  if (options.nextKey === undefined) {
    // Real rotation: persist the fresh key (Keychain first, 0600 file fallback).
    const hex = newKey.toString("hex");
    const saved = runSecurity(["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", keychainAccount(), "-w", hex]) !== null;
    if (!saved) {
      mkdirSync(home(), { recursive: true, mode: 0o700 });
      const keyFile = join(home(), "store.key");
      writeFileSync(keyFile, hex + "\n", { mode: 0o600 });
      chmodSync(keyFile, 0o600);
    }
  }
  saveStore(entries, file, newKey);
  return { entries: entries.length, keySource: options.nextKey === undefined ? "keychain" : "file" };
}

/** Store-backed cookie entries in CookieEntry-compatible shape for the gatherer. */
export function storeEntriesAsCookieEntries(file: string = defaultStoreFile(), masterKey?: Buffer): {
  host: string; name: string; value: string; path: string; secure: boolean; httpOnly: boolean;
  sameSite: "unspecified"; createdAt: string | null; expiresAt: string | null; session: boolean;
  browser: string; profile: string;
}[] {
  return loadStore(file, masterKey).map((e) => ({
    browser: "portable",
    profile: "store",
    host: e.host,
    name: e.name,
    value: e.value,
    path: e.path,
    secure: e.secure,
    httpOnly: e.httpOnly,
    sameSite: "unspecified" as const,
    createdAt: e.importedAt,
    expiresAt: e.expiresAt,
    session: e.expiresAt === null,
  }));
}
