/**
 * Local HTTP daemon exposing the cookie-proxy to any language on this machine.
 *
 * - Binds 127.0.0.1 only; never a public interface.
 * - Bearer-token auth: a random token is generated on first start and kept at
 *   ~/.read-cookies/token (mode 0600). Clients send `Authorization: Bearer ...`.
 * - No endpoint ever returns cookie names or values — only counts and responses
 *   proxied with cookies injected server-side.
 *
 * Endpoints:
 *   GET  /health            → {"ok":true,...} (no auth; readiness probe)
 *   POST /v1/request        → body: ProxyRequestSpec JSON; returns ProxyResponse
 *   POST /v1/cookies/count  → body: {"browser?","domain?"}; returns counts only
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { executeProxiedRequest, type ProxyRequestSpec, type CookieGatherer, browserCookieGatherer } from "./httpproxy.ts";
import { findBrowser, BROWSERS } from "./browsers.ts";
import { countChromiumCookiesMatching } from "./chromium.ts";
import { extractFirefoxCookies } from "./firefox.ts";
import { extractSafariCookies } from "./safari.ts";

export const DEFAULT_PORT = 7666;
export const DEFAULT_TOKEN_FILE = join(homedir(), ".read-cookies", "token");
const MAX_BODY_BYTES = 10 << 20;

export interface ServerOptions {
  port?: number;
  host?: string;
  tokenFile?: string;
  /** regenerate the auth token even if one exists */
  rotateToken?: boolean;
  /** supply the bearer token directly (tests); skips the token file */
  token?: string;
  /** injectable cookie source for tests */
  gather?: CookieGatherer;
}

export function loadOrCreateToken(tokenFile: string, rotate = false): string {
  if (!rotate && existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  return token;
}

function tokenAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (match === null) return false;
  const given = Buffer.from(match[1] ?? "", "utf8");
  const expected = Buffer.from(token, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function countCookies(browserKey: string | undefined, domain: string | undefined): Promise<{ total: number; browsers: { browser: string; count: number }[]; errors: string[] }> {
  const options = { domains: domain !== undefined ? [domain] : [], names: [], profiles: [], includeExpired: false, limit: 0, redact: false };
  const keys = browserKey !== undefined && browserKey !== "all" ? [browserKey] : BROWSERS.map((b) => b.key);
  const perBrowser: { browser: string; count: number }[] = [];
  const errors: string[] = [];
  let total = 0;
  for (const key of keys) {
    const b = findBrowser(key);
    if (b === undefined) continue;
    if (b.kind === "chromium") {
      const { count, errors: errs } = await countChromiumCookiesMatching(b, options);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count });
      total += count;
    } else if (b.kind === "firefox") {
      const { cookies, errors: errs } = extractFirefoxCookies(b, options);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count: cookies.length });
      total += cookies.length;
    } else {
      const { cookies, errors: errs } = extractSafariCookies(b, options);
      errors.push(...errs.map((e) => `${b.key}: ${e}`));
      perBrowser.push({ browser: key, count: cookies.length });
      total += cookies.length;
    }
  }
  return { total, browsers: perBrowser, errors };
}

export interface RunningServer {
  port: number;
  tokenFile: string;
  close: () => Promise<void>;
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? DEFAULT_PORT;
  const tokenFile = options.tokenFile ?? DEFAULT_TOKEN_FILE;
  const token = options.token ?? loadOrCreateToken(tokenFile, options.rotateToken ?? false);
  const gather = options.gather ?? browserCookieGatherer;

  const httpServer = createHttpServer((req, res) => {
    void handle(req, res).catch((err) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const finish = (status: number): void => {
      process.stderr.write(`read-cookies serve: ${req.method} ${req.url} -> ${status} (${Date.now() - started}ms)\n`);
    };
    try {
      if (req.method === "GET" && req.url === "/health") {
        sendJson(res, 200, { ok: true, service: "read-cookies", version: 1 });
        finish(200);
        return;
      }
      if (!tokenAuthorized(req, token)) {
        res.setHeader("www-authenticate", "Bearer");
        sendJson(res, 401, { error: "missing or invalid bearer token (see the token file printed at startup)" });
        finish(401);
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/request" || req.url === "/v1/request/")) {
        const raw = await readBody(req);
        let spec: ProxyRequestSpec;
        try {
          spec = JSON.parse(raw) as ProxyRequestSpec;
        } catch {
          sendJson(res, 400, { error: "body is not valid JSON" });
          finish(400);
          return;
        }
        if (typeof spec.url !== "string" || spec.url === "") {
          sendJson(res, 400, { error: "missing required field: url" });
          finish(400);
          return;
        }
        try {
          const result = await executeProxiedRequest(spec, gather);
          sendJson(res, 200, result);
          finish(200);
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
          finish(502);
        }
        return;
      }

      if (req.method === "POST" && (req.url === "/v1/cookies/count" || req.url === "/v1/cookies/count/")) {
        const raw = await readBody(req);
        let parsed: { browser?: string; domain?: string } = {};
        if (raw.trim() !== "") {
          try {
            parsed = JSON.parse(raw) as { browser?: string; domain?: string };
          } catch {
            sendJson(res, 400, { error: "body is not valid JSON" });
            finish(400);
            return;
          }
        }
        const result = await countCookies(parsed.browser, parsed.domain);
        sendJson(res, 200, result);
        finish(200);
        return;
      }

      sendJson(res, 404, { error: `unknown route ${req.method} ${req.url}` });
      finish(404);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      finish(400);
    }
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => resolve());
  });
  const address = httpServer.address();
  const port = typeof address === "object" && address !== null ? address.port : requestedPort;
  if (options.token === undefined) {
    statSync(tokenFile); // sanity: token file must exist
  }

  return {
    port,
    tokenFile,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.closeAllConnections();
        httpServer.close((err) => (err === undefined ? resolve() : reject(err)));
      }),
  };
}
