import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";
import {
  detectVersion,
  deriveKey,
  emptyKey,
  decryptChromiumCBC,
  decryptChromiumGCM,
  decryptCookieValue,
  stripHostHash,
} from "../src/crypto.ts";

const CBC_IV = Buffer.alloc(16, 0x20);

function encryptCBC(key: Buffer, plaintext: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-cbc", key, CBC_IV);
  return Buffer.concat([Buffer.from("v10"), cipher.update(plaintext), cipher.final()]);
}

test("deriveKey produces 16 deterministic bytes (Chromium PBKDF2 params)", () => {
  const a = deriveKey("peanuts");
  const b = deriveKey("peanuts");
  assert.equal(a.length, 16);
  assert.deepEqual(a, b, "PBKDF2 must be deterministic for the same secret");
  assert.notDeepEqual(a, deriveKey("other-secret"));
  // Documented parameter set: PBKDF2-HMAC-SHA1, salt "saltysalt", 1003 iterations.
  const manual = pbkdf2Sync("peanuts", "saltysalt", 1003, 16, "sha1");
  assert.deepEqual(a, manual);
});

test("CBC round-trip with derived key", () => {
  const key = deriveKey("some-keychain-secret");
  const plaintext = Buffer.from("hello session cookie value");
  const blob = encryptCBC(key, plaintext);
  assert.equal(detectVersion(blob), "v10");
  assert.equal(decryptChromiumCBC(key, blob).toString("utf8"), "hello session cookie value");
});

test("CBC falls back to Chromium's empty key on padding failure", () => {
  const plaintext = Buffer.from("written under kEmptyKey");
  const blob = encryptCBC(emptyKey(), plaintext);
  const wrongKey = deriveKey("not-the-right-secret");
  assert.equal(decryptChromiumCBC(wrongKey, blob).toString("utf8"), "written under kEmptyKey");
});

test("CBC rejects truncated ciphertext", () => {
  assert.throws(() => decryptChromiumCBC(deriveKey("k"), Buffer.from("v10short")));
});

test("GCM round-trip for v20-style blobs", () => {
  const key = Buffer.alloc(32, 7);
  const nonce = Buffer.alloc(12, 1);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(Buffer.from("gcm payload")), cipher.final()]);
  const tag = cipher.getAuthTag();
  const blob = Buffer.concat([Buffer.from("v20"), nonce, ct, tag]);
  assert.equal(decryptChromiumGCM(key, blob).toString("utf8"), "gcm payload");
});

test("stripHostHash removes the Chrome 130+ SHA256(host) prefix", () => {
  const host = ".example.com";
  const value = "session=abc123";
  const hashed = Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)]);
  assert.equal(stripHostHash(hashed, host).toString("utf8"), value);
  // Unrelated prefix: value returned unchanged.
  assert.equal(stripHostHash(Buffer.from(value), host).toString("utf8"), value);
});

test("decryptCookieValue dispatches v10 and strips host hash", () => {
  const key = deriveKey("secret");
  const host = "github.com";
  const value = "tab=1";
  const plain = Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)]);
  const blob = encryptCBC(key, plain);
  const decrypted = decryptCookieValue(blob, key, host);
  assert.notEqual(decrypted, null);
  assert.equal(decrypted?.toString("utf8"), value);
});

test("decryptCookieValue returns unrecognizable blobs as-is", () => {
  const raw = Buffer.from("plain-old-value");
  assert.equal(decryptCookieValue(raw, deriveKey("k"), "h")?.toString("utf8"), "plain-old-value");
});

test("decryptCookieValue swallows undecryptable blobs as null", () => {
  const garbage = Buffer.concat([Buffer.from("v10"), Buffer.alloc(32, 0xff)]);
  assert.equal(decryptCookieValue(garbage, deriveKey("k"), "h"), null);
});

test("decryptCookieValue handles empty blobs", () => {
  const empty = Buffer.alloc(0);
  assert.equal(decryptCookieValue(empty, deriveKey("k"), "h")?.length, 0);
});
