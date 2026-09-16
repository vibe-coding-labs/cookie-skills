/**
 * Chromium cookie decryption, ported from the approach used by
 * HackBrowserData (github.com/moonD4rk/HackBrowserData), which mirrors
 * Chromium's os_crypt implementation.
 *
 * On macOS a Chromium browser stores one "Safe Storage" secret in the login
 * Keychain (account e.g. "Chrome"). The AES key is PBKDF2-HMAC-SHA1(secret,
 * "saltysalt", 1003, 16 bytes). Cookie blobs are prefixed with a version tag:
 * - v10: AES-128-CBC with a fixed IV of 16 x 0x20 (macOS/Linux)
 * - v11: same as v10 but Linux keyring key (not emitted on macOS)
 * - v20: AES-256-GCM, Windows app-bound encryption (not emitted on macOS)
 * Since Chrome 130 (schema 24) the decrypted value is prefixed with
 * SHA256(host_key), which must be stripped.
 */
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";

const PBKDF2_SALT = "saltysalt";
const PBKDF2_ITERATIONS = 1003;
const PBKDF2_KEY_LEN = 16;
/** Chromium's fixed AES-CBC IV: 16 bytes of 0x20 (space). */
const CBC_IV = Buffer.alloc(16, 0x20);

export type CipherVersion = "v10" | "v11" | "v20" | "v12" | "DPAPI" | "unknown";

export function detectVersion(blob: Buffer): CipherVersion {
  if (blob.length < 3) return "unknown";
  const tag = blob.subarray(0, 3).toString("latin1");
  if (tag === "v10" || tag === "v11" || tag === "v20" || tag === "v12") return tag;
  if (blob.subarray(0, 5).toString("latin1") === "DPAPI") return "DPAPI";
  return "unknown";
}

/** Derive the AES-128 key from a Keychain "Safe Storage" secret. */
export function deriveKey(secret: Buffer | string): Buffer {
  return pbkdf2Sync(secret, PBKDF2_SALT, PBKDF2_ITERATIONS, PBKDF2_KEY_LEN, "sha1");
}

/**
 * Chromium's kEmptyKey fallback (PBKDF2 over an empty password, single
 * iteration): used when data was written under a corrupted/absent key,
 * e.g. KWallet breakage (crbug.com/40055416).
 */
let emptyKeyCache: Buffer | null = null;
export function emptyKey(): Buffer {
  if (emptyKeyCache === null) {
    emptyKeyCache = pbkdf2Sync(Buffer.alloc(0), PBKDF2_SALT, 1, PBKDF2_KEY_LEN, "sha1");
  }
  return emptyKeyCache;
}

/** AES-128-CBC decrypt of a "v10"/"v11" blob: strip 3-byte tag, fixed IV, PKCS7. */
export function decryptChromiumCBC(key: Buffer, blob: Buffer): Buffer {
  if (blob.length < 3 + 16) {
    throw new Error(`ciphertext too short for CBC (${blob.length} bytes)`);
  }
  const body = blob.subarray(3);
  const tryKey = (k: Buffer): Buffer => {
    const decipher = createDecipheriv("aes-128-cbc", k, CBC_IV);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  };
  try {
    return tryKey(key);
  } catch {
    // Padding error under the primary key: retry Chromium's empty-key fallback.
    return tryKey(emptyKey());
  }
}

/** AES-GCM decrypt for "v10"-GCM (Windows) and "v20" blobs: 3B tag + 12B nonce + ct + 16B auth tag. */
export function decryptChromiumGCM(key: Buffer, blob: Buffer): Buffer {
  if (blob.length < 3 + 12 + 16) {
    throw new Error(`ciphertext too short for GCM (${blob.length} bytes)`);
  }
  const nonce = blob.subarray(3, 3 + 12);
  const body = blob.subarray(3 + 12, blob.length - 16);
  const authTag = blob.subarray(blob.length - 16);
  const algorithm = key.length === 32 ? "aes-256-gcm" : "aes-128-gcm";
  const decipher = createDecipheriv(algorithm, key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/**
 * Chrome 130+ (schema 24) prepends SHA256(host_key) to the plaintext to break
 * cross-domain cookie replay. Strip it when the prefix matches; leave the
 * value untouched otherwise (older builds, or already-stripped values).
 */
export function stripHostHash(plaintext: Buffer, host: string): Buffer {
  if (plaintext.length < 32) return plaintext;
  const expected = createHash("sha256").update(host, "utf8").digest();
  if (plaintext.subarray(0, 32).equals(expected)) {
    return plaintext.subarray(32);
  }
  return plaintext;
}

/**
 * Decrypt one encrypted_value blob. Returns null when the blob cannot be
 * decrypted with the given key (caller decides whether that is fatal).
 */
export function decryptCookieValue(blob: Buffer, key: Buffer, host: string): Buffer | null {
  if (blob.length === 0) return Buffer.alloc(0);
  try {
    switch (detectVersion(blob)) {
      case "v10": {
        // A 32-byte key means the blob was sealed with GCM (Windows-style);
        // the 16-byte macOS/Linux key decrypts with CBC.
        const plain = key.length === 32 ? decryptChromiumGCM(key, blob) : decryptChromiumCBC(key, blob);
        return stripHostHash(plain, host);
      }
      case "v11":
        return stripHostHash(decryptChromiumCBC(key, blob), host);
      case "v20":
        return stripHostHash(decryptChromiumGCM(key, blob), host);
      case "v12":
        throw new Error("v12 (Chromium SecretPortal / Flatpak) is not supported");
      case "DPAPI":
        throw new Error("DPAPI blob found on a non-Windows host; cannot decrypt");
      default:
        // No recognizable prefix: some Chromium forks store unencrypted values.
        return blob;
    }
  } catch {
    return null;
  }
}
