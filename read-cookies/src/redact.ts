/**
 * Value-based response scrubbing — the return half of the "cookies never pass
 * through the agent" guarantee.
 *
 * Domain-scoped injection (httpproxy.ts) controls WHERE credentials travel.
 * This module controls what comes BACK: any target — an echo/debug endpoint,
 * a page that prints request headers, a redirect Location — can reflect the
 * very values we injected into it. Since the injected values are known inside
 * the process, every response is scanned for them and every literal occurrence
 * is replaced before the response reaches the agent.
 *
 * Rules:
 * - Exact-substring matching only (no regex): no false positives beyond a
 *   literal occurrence of the secret itself.
 * - Secrets shorter than MIN_SECRET_LEN bytes are not scrubbed from free
 *   text — a 1-4 character value would corrupt documents while adding no
 *   real safety. Short values remain protected by domain scoping.
 * - Base64 response bodies are scanned at all three byte alignments; hits
 *   are replaced with the base64 of "REDACTED" so the field stays decodable.
 */
const MARKERS = {
  cookie: "[REDACTED:cookie-value]",
  credential: "[REDACTED:credential]",
} as const;

export type SecretKind = keyof typeof MARKERS;

/** Secrets below this many UTF-8 bytes are not scrubbed from free text. */
export const MIN_SECRET_LEN = 8;

/** Replacement marker inside base64 bodies: base64("REDACTED") without padding. */
export const BASE64_MARKER = Buffer.from("REDACTED", "utf8").toString("base64").replace(/=+$/, "");

/**
 * Shape-based secret detection (opt-in via `detectSecretPatterns`). Each entry
 * is a pattern that is essentially never legitimate plaintext in a response:
 *  - jwt: compact JWS — three base64url segments (header starts with "eyJ",
 *    i.e. `{"` in base64), each long enough to rule out dot-separated ids.
 */
export const SECRET_PATTERNS: { re: RegExp; marker: string }[] = [
  { re: /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g, marker: "[REDACTED:jwt-like]" },
];

/**
 * The three alignment-dependent encodings a value can have inside a base64
 * stream. The first/last character of an alignment variant mixes bits with
 * the surrounding bytes, so those edge characters are trimmed — the remaining
 * substring is exactly what the aligned stream must contain.
 */
export function base64Candidates(value: string): string[] {
  const v = Buffer.from(value, "utf8");
  const strip = (s: Buffer): string => s.toString("base64").replace(/=+$/, "");
  const candidates = [
    strip(v).slice(0, -1),
    strip(Buffer.concat([Buffer.alloc(1), v])).slice(2, -1),
    strip(Buffer.concat([Buffer.alloc(2), v])).slice(3, -1),
  ];
  return candidates.filter((c) => c.length >= 6);
}

export interface ScrubResult {
  text: string;
  /** number of literal occurrences replaced */
  hits: number;
}

export class SecretScrubber {
  private readonly secrets = new Map<string, SecretKind>();

  /** Register a secret value observed during request execution. */
  add(value: string, kind: SecretKind): void {
    if (value.length > 0 && Buffer.byteLength(value, "utf8") >= MIN_SECRET_LEN) {
      this.secrets.set(value, kind);
    }
  }

  /** How many distinct secrets are registered. */
  get size(): number {
    return this.secrets.size;
  }

  /** Replace every literal occurrence of every registered secret. */
  scrubText(text: string): ScrubResult {
    let hits = 0;
    let out = text;
    // Longest first so a value that contains another value is fully removed.
    const sorted = [...this.secrets.keys()].sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      const marker = MARKERS[this.secrets.get(secret) as SecretKind];
      const parts = out.split(secret);
      if (parts.length > 1) {
        hits += parts.length - 1;
        out = parts.join(marker);
      }
    }
    return { text: out, hits };
  }

  /** Scrub a base64 body for base64-encoded secrets at any byte alignment. */
  scrubBase64(b64: string): ScrubResult {
    let hits = 0;
    let out = b64;
    const sorted = [...this.secrets.keys()].sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      for (const candidate of base64Candidates(secret)) {
        const parts = out.split(candidate);
        if (parts.length > 1) {
          hits += parts.length - 1;
          out = parts.join(BASE64_MARKER);
        }
      }
    }
    return { text: out, hits };
  }

  /**
   * Shape-based pass for secrets the tool never injected but the response may
   * still contain (a site returning the session's JWT in its body, an API
   * echoing the Bearer credential). Caller-controlled via
   * `detectSecretPatterns` — off by default because shape matching can
   * (rarely) hit values that are not credentials.
   */
  scrubPatterns(text: string): ScrubResult {
    let hits = 0;
    let out = text;
    for (const { re, marker } of SECRET_PATTERNS) {
      out = out.replace(re, () => {
        hits += 1;
        return marker;
      });
    }
    return { text: out, hits };
  }
}
