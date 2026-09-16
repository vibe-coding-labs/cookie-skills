/**
 * read-cookies client SDK (Node.js, stdlib fetch only) for the local
 * cookie-proxy daemon. Cookie values never appear in responses — see
 * docs/api.md for the full HTTP contract.
 *
 * Usage as a library:
 *
 *   import { ReadCookiesClient } from "./read-cookies-client.mjs";
 *   const client = new ReadCookiesClient();                 // token from default file
 *   const result = await client.request({ url: "https://api.github.com/user" });
 *   console.log(result.status, result.body);
 *
 * Usage as a CLI:
 *
 *   node read-cookies-client.mjs request --url https://api.github.com/user
 *   node read-cookies-client.mjs count --domain github.com
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_BASE_URL = "http://127.0.0.1:7666";
export const DEFAULT_TOKEN_FILE = join(homedir(), ".read-cookies", "token");

export class ReadCookiesClient {
  constructor({ baseUrl = process.env.READ_COOKIES_BASE_URL ?? DEFAULT_BASE_URL, token = process.env.READ_COOKIES_TOKEN, tokenFile = process.env.READ_COOKIES_TOKEN_FILE ?? DEFAULT_TOKEN_FILE } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/$/, "");
    this.token = token ?? readFileSync(tokenFile, "utf8").trim();
  }

  async #post(path, payload) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify(payload ?? {}),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`read-cookies API ${response.status}: ${text}`);
    }
    if (!response.ok) {
      throw new Error(`read-cookies API ${response.status}: ${parsed.error ?? text}`);
    }
    return parsed;
  }

  /** Proxy an HTTP request with matching browser cookies injected server-side. */
  request(spec) {
    return this.#post("/v1/request", spec);
  }

  /** Cookie counts only (never names/values, never triggers the Keychain). */
  count({ browser, domain } = {}) {
    return this.#post("/v1/cookies/count", { ...(browser !== undefined && { browser }), ...(domain !== undefined && { domain }) });
  }
}

// --- CLI ---
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const readFlag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const command = argv.find((a, i) => i === 0 || !argv[i - 1].startsWith("--"));
  const client = new ReadCookiesClient();
  if (command === "request") {
    const spec = { url: readFlag("--url"), method: readFlag("--method") ?? "GET" };
    const body = readFlag("--body");
    if (body !== undefined) spec.body = body;
    const browser = readFlag("--browser");
    if (browser !== undefined) spec.browser = browser;
    if (argv.includes("--follow")) spec.followRedirects = true;
    const result = await client.request(spec);
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "count") {
    const result = await client.count({ browser: readFlag("--browser"), domain: readFlag("--domain") });
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.error(`usage: node read-cookies-client.mjs <request|count> [--url URL] [--method M] [--body B] [--browser K] [--domain D] [--follow]`);
    process.exit(2);
  }
}
