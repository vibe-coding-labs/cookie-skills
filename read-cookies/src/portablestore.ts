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
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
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

export const STORE_FILE = join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "store.json");
const KEYCHAIN_SERVICE = "read-cookies-store-key";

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

export function loadStore(file: string = STORE_FILE, masterKey?: Buffer): StoreEntry[] {
  if (!existsSync(file)) return [];
  const master = masterKey ?? getStoreKey().key;
  const raw = JSON.parse(readFileSync(file, "utf8")) as EncryptedFile;
  return decryptStore(raw, master);
}

export function saveStore(entries: StoreEntry[], file: string = STORE_FILE, masterKey?: Buffer): void {
  const master = masterKey ?? getStoreKey().key;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const enc = encryptStore(entries, master);
  writeFileSync(file, JSON.stringify(enc, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function addEntries(newEntries: StoreEntry[], file: string = STORE_FILE, masterKey?: Buffer): number {
  const existing = loadStore(file, masterKey);
  let added = 0;
  for (const e of newEntries) {
    const idx = existing.findIndex((x) => x.host === e.host && x.name === e.name && x.path === e.path);
    if (idx >= 0) existing[idx] = e;
    else { existing.push(e); added += 1; }
  }
  saveStore(existing, file, masterKey);
  return added;
}

/** Store-backed cookie entries in CookieEntry-compatible shape for the gatherer. */
export function storeEntriesAsCookieEntries(file: string = STORE_FILE, masterKey?: Buffer): {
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
