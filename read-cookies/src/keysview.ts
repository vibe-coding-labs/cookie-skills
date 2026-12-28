/**
 * The view of localStorage keys that may leave the process.
 *
 * Values are credentials (Bearer tokens, session ids): the CLI and MCP expose
 * key NAMES only, plus a length fingerprint so callers can tell an empty slot
 * from a populated one. Plaintext is reserved for daemon-side injection
 * (`send --auth-key`) and a user-confirmed reveal.
 */
import type { LocalStorageKey } from "./localstorage.ts";

export interface MaskedLocalStorageKey {
  origin: string;
  key: string;
  /** `redacted(len=N)` for a populated value, `""` for an empty one */
  value: string;
  source: string;
}

export function maskKeyValues(keys: LocalStorageKey[]): MaskedLocalStorageKey[] {
  return keys.map((k) => ({
    origin: k.origin,
    key: k.key,
    value: k.value === "" ? "" : `redacted(len=${Buffer.byteLength(k.value, "utf8")})`,
    source: k.source,
  }));
}
