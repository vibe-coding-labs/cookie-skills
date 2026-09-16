/**
 * read-cookies CLI — lets an AI agent use cookies stored by the browsers on
 * this macOS machine. Zero runtime dependencies: run with
 * `node src/cli.ts <command> [options]` (Node >= 22.18).
 *
 * Commands:
 *   list                      detect browsers/profiles and count cookies
 *   cookies [options]         extract cookie values (prints them — prefer send/serve)
 *   send [options]            proxy one HTTP request with cookies injected
 *                             server-side; prints only the response
 *   serve [options]           start the local HTTP daemon (127.0.0.1) exposing
 *                             /v1/request for any language on this machine
 */
import type { BrowserReport, CookieEntry, CookieGroup, ExtractOptions } from "./types.ts";
import { BROWSERS, findBrowser, chromiumCookieDbPaths } from "./browsers.ts";
import { countChromiumCookies, extractChromiumCookies, countChromiumCookiesMatching } from "./chromium.ts";
import { firefoxProfileDbPaths, countFirefoxCookies, extractFirefoxCookies } from "./firefox.ts";
import { safariCookiePath, countSafariCookies, extractSafariCookies } from "./safari.ts";
import { readFileSync } from "node:fs";
import { executeProxiedRequest, type ProxyRequestSpec, type ProxyResponse } from "./httpproxy.ts";
import { startServer, DEFAULT_PORT, DEFAULT_TOKEN_FILE } from "./server.ts";

interface CliArgs {
  command: string;
  browser: string;
  domains: string[];
  names: string[];
  profiles: string[];
  format: "json" | "header" | "netscape" | "text";
  includeExpired: boolean;
  redact: boolean;
  limit: number;
  countOnly: boolean;
  help: boolean;
  url: string;
  method: string;
  data: string | null;
  dataBinary: string | null;
  jsonFlag: boolean;
  params: [string, string][];
  headers: string[];
  follow: boolean;
  maxRedirects: number;
  timeoutSec: number;
  output: string | null;
  port: number;
  tokenFile: string;
  rotateToken: boolean;
}

const USAGE = `read-cookies — use cookies stored by local browsers on this Mac (for AI agents)

Usage:
  node src/cli.ts list [options]
  node src/cli.ts cookies [options]
  node src/cli.ts send --url <url> [options]
  node src/cli.ts serve [options]

Commands:
  list      detect installed browsers, profiles and cookie counts
  cookies   extract cookie values (WARNING: prints secrets — prefer send/serve)
  send      perform an HTTP request with matching cookies injected here;
            only the response is printed — cookie values never reach you
  serve     run the local cookie-proxy daemon (127.0.0.1) with a JSON API;
            pair with the SDK clients in clients/ and docs/api.md

Options (cookies/list):
  --browser <key|all>    browser to read: chrome, edge, brave, arc, opera, vivaldi,
                         chromium, firefox, safari, ... or "all" (default: all)
  --domain <host>        match cookie host by suffix (repeatable)
  --name <name>          exact cookie name match (repeatable)
  --profile <name>       profile directory filter (repeatable)
  --format <type>        cookies: json (default) | header | netscape;  send: json (default) | text
  --expired              include expired cookies
  --redact               mask values as redacted(len=N)
  --limit <n>            max cookies per profile, newest first (default: 1000)
  --count                counts only; never decrypts, never touches the Keychain

Options (send):
  --url <url>            target URL (required)
  --method <verb>        GET (default) | POST | PUT | PATCH | DELETE | HEAD
  --data <body|@file>    request body as text (@file reads a UTF-8 file)
  --data-binary <@file>  request body from file, sent byte-for-byte (binary safe)
  --json <text>          request body with content-type: application/json
  --param <"k=v">        query parameter, URL-encoded (repeatable)
  --header <"K: V">      extra request header (repeatable)
  --follow               follow redirects, re-injecting cookies per hop
  --max-redirects <n>    default 5
  --timeout <seconds>    default 30
  --output <file>        save the raw response body to a file instead of stdout

Options (serve):
  --port <n>             listen port (default: ${DEFAULT_PORT})
  --token-file <path>    bearer token file (default: ${DEFAULT_TOKEN_FILE})
  --rotate-token         generate a fresh token on start

Notes:
  * send/serve are the recommended interface: cookies stay inside this tool.
  * Chromium browsers keep their cookie key in the macOS Keychain: the first
    decryption run pops a consent dialog — the user must click "Always Allow".
    Use --count or the /v1/cookies/count endpoint to avoid triggering it.
  * Safari requires Full Disk Access for the host terminal app.

Examples:
  node src/cli.ts list
  node src/cli.ts cookies --browser chrome --domain github.com --count
  node src/cli.ts send --url https://api.github.com/user --header "Accept: application/vnd.api+json"
  node src/cli.ts send --url https://example.com/api -X POST --data '{"a":1}' --follow
  node src/cli.ts serve &      # then see docs/api.md for the HTTP API + SDKs
`;

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    command: "",
    browser: "all",
    domains: [],
    names: [],
    profiles: [],
    format: "json",
    includeExpired: false,
    redact: false,
    limit: 1000,
    countOnly: false,
    help: false,
    url: "",
    method: "GET",
    data: null,
    dataBinary: null,
    jsonFlag: false,
    params: [],
    headers: [],
    follow: false,
    maxRedirects: 5,
    timeoutSec: 30,
    output: null,
    port: DEFAULT_PORT,
    tokenFile: DEFAULT_TOKEN_FILE,
    rotateToken: false,
  };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) {
        throw new UsageError(`missing value for ${arg}`);
      }
      return v;
    };
    switch (arg) {
      case "--browser":
        args.browser = next();
        break;
      case "--domain":
        args.domains.push(next());
        break;
      case "--name":
        args.names.push(next());
        break;
      case "--profile":
        args.profiles.push(next());
        break;
      case "--format": {
        const fmt = next();
        if (fmt !== "json" && fmt !== "header" && fmt !== "netscape" && fmt !== "text") {
          throw new UsageError(`unknown --format "${fmt}" (expected json|header|netscape|text)`);
        }
        args.format = fmt;
        break;
      }
      case "--expired":
        args.includeExpired = true;
        break;
      case "--redact":
        args.redact = true;
        break;
      case "--limit": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) {
          throw new UsageError("--limit expects a positive integer");
        }
        args.limit = n;
        break;
      }
      case "--count":
        args.countOnly = true;
        break;
      case "--url":
      case "-u":
        args.url = next();
        break;
      case "--method":
      case "-X":
        args.method = next();
        break;
      case "--data":
      case "-d":
        args.data = next();
        break;
      case "--data-binary":
        args.dataBinary = next();
        break;
      case "--json":
        args.jsonFlag = true;
        args.data = next();
        break;
      case "--param":
        {
          const raw = next();
          const eq = raw.indexOf("=");
          if (eq <= 0) {
            throw new UsageError(`--param expects "name=value", got "${raw}"`);
          }
          args.params.push([raw.slice(0, eq).trim(), raw.slice(eq + 1)]);
        }
        break;
      case "--header":
      case "-H":
        args.headers.push(next());
        break;
      case "--follow":
      case "-L":
        args.follow = true;
        break;
      case "--max-redirects": {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0) {
          throw new UsageError("--max-redirects expects a non-negative integer");
        }
        args.maxRedirects = n;
        break;
      }
      case "--timeout": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0) {
          throw new UsageError("--timeout expects a positive integer (seconds)");
        }
        args.timeoutSec = n;
        break;
      }
      case "--output":
      case "-o":
        args.output = next();
        break;
      case "--port": {
        const n = Number(next());
        if (!Number.isInteger(n) || n <= 0 || n > 65535) {
          throw new UsageError("--port expects an integer in 1..65535");
        }
        args.port = n;
        break;
      }
      case "--token-file":
        args.tokenFile = next();
        break;
      case "--rotate-token":
        args.rotateToken = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new UsageError(`unknown option "${arg}"`);
        }
        positional.push(arg);
    }
  }
  if (args.command === "") {
    if (positional.length === 0) {
      throw new UsageError("missing command (list | cookies | send | serve)");
    }
    const cmd = positional[0] ?? "";
    if (cmd !== "list" && cmd !== "cookies" && cmd !== "send" && cmd !== "serve") {
      throw new UsageError(`unknown command "${cmd}" (expected list | cookies | send | serve)`);
    }
    args.command = cmd;
  }
  return args;
}

class UsageError extends Error {}

function extractOptionsFor(args: CliArgs): ExtractOptions {
  return {
    domains: args.domains,
    names: args.names,
    profiles: args.profiles,
    includeExpired: args.includeExpired,
    limit: args.limit,
    redact: args.redact,
  };
}

function redactValues(cookies: CookieEntry[], redact: boolean): CookieEntry[] {
  if (!redact) return cookies;
  return cookies.map((c) => ({ ...c, value: c.value === "" ? "" : `redacted(len=${Buffer.byteLength(c.value, "utf8")})` }));
}

async function runList(args: CliArgs): Promise<BrowserReport[]> {
  const selected = selectBrowsers(args.browser);
  const reports: BrowserReport[] = [];
  for (const b of selected) {
    const report: BrowserReport = {
      key: b.key,
      name: b.name,
      kind: b.kind,
      userDataDir: b.userDataDir,
      keychainAccount: b.keychainAccount,
      detected: false,
      profiles: [],
      errors: [],
    };
    if (b.kind === "chromium") {
      for (const { profile, dbPath } of chromiumCookieDbPaths(b.userDataDir)) {
        report.detected = true;
        report.profiles.push({ name: profile, cookiePath: dbPath, cookieCount: countChromiumCookies(dbPath) });
      }
    } else if (b.kind === "firefox") {
      for (const { profile, dbPath } of firefoxProfileDbPaths(b.userDataDir)) {
        report.detected = true;
        report.profiles.push({ name: profile, cookiePath: dbPath, cookieCount: countFirefoxCookies(dbPath) });
      }
    } else {
      const path = safariCookiePath();
      if (path !== null) {
        report.detected = true;
        const { count, error } = countSafariCookies();
        report.profiles.push({ name: "default", cookiePath: path, cookieCount: count });
        if (error !== undefined) {
          report.errors.push(error);
        }
      }
    }
    reports.push(report);
  }
  return reports;
}

function selectBrowsers(key: string) {
  if (key === "all") return BROWSERS;
  const b = findBrowser(key);
  if (b === undefined) {
    throw new UsageError(`unknown browser "${key}" (available: ${BROWSERS.map((x) => x.key).join(", ")}, all)`);
  }
  return [b];
}

async function runCookies(args: CliArgs): Promise<CookieGroup[]> {
  const options = extractOptionsFor(args);
  const groups: CookieGroup[] = [];
  for (const b of selectBrowsers(args.browser)) {
    const group: CookieGroup = { browser: b.key, profile: "*", cookies: [], errors: [] };
    if (args.countOnly) {
      if (b.kind === "chromium") {
        const { count, errors } = await countChromiumCookiesMatching(b, options);
        group.count = count;
        group.errors = errors;
      } else if (b.kind === "firefox") {
        const { cookies, errors } = extractFirefoxCookies(b, options);
        group.count = cookies.length;
        group.errors = errors;
      } else {
        const { cookies, errors } = extractSafariCookies(b, options);
        group.count = cookies.length;
        group.errors = errors;
      }
      groups.push(group);
      continue;
    }
    if (b.kind === "chromium") {
      const { cookies, errors } = await extractChromiumCookies(b, options);
      group.cookies = redactValues(cookies, args.redact);
      group.errors = errors;
    } else if (b.kind === "firefox") {
      const { cookies, errors } = extractFirefoxCookies(b, options);
      group.cookies = redactValues(cookies, args.redact);
      group.errors = errors;
    } else {
      const { cookies, errors } = extractSafariCookies(b, options);
      group.cookies = redactValues(cookies, args.redact);
      group.errors = errors;
    }
    groups.push(group);
  }
  return groups;
}

function toHeader(groups: CookieGroup[]): string {
  const lines: string[] = [];
  for (const g of groups) {
    if (g.cookies.length === 0) continue;
    for (const err of g.errors) lines.push(`# error: ${g.browser}: ${err}`);
    lines.push(`# ${g.browser}`);
    const pairs = g.cookies.map((c) => `${c.name}=${c.value}`);
    lines.push(`Cookie: ${pairs.join("; ")}`);
  }
  return lines.join("\n");
}

function toNetscape(groups: CookieGroup[]): string {
  const lines = ["# Netscape HTTP Cookie File", "# domain\tincludeSubdomains\tpath\tsecure\texpiry\tname\tvalue"];
  for (const g of groups) {
    for (const c of g.cookies) {
      const domain = c.host;
      const includeSub = c.host.startsWith(".") ? "TRUE" : "FALSE";
      const expiry = c.expiresAt === null ? "0" : String(Math.floor(Date.parse(c.expiresAt) / 1000));
      lines.push(`${domain}\t${includeSub}\t${c.path}\t${c.secure ? "TRUE" : "FALSE"}\t${expiry}\t${c.name}\t${c.value}`);
    }
  }
  return lines.join("\n");
}

function parseHeaderFlag(raw: string): [string, string] {
  const idx = raw.indexOf(":");
  if (idx <= 0) {
    throw new UsageError(`--header expects "Name: value", got "${raw}"`);
  }
  return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

function specFor(args: CliArgs): ProxyRequestSpec {
  if (args.url === "") {
    throw new UsageError("send requires --url <url>");
  }
  const headers: Record<string, string> = {};
  for (const raw of args.headers) {
    const [name, value] = parseHeaderFlag(raw);
    headers[name] = value;
  }
  if (args.jsonFlag && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  // Binary body: --data-binary @file reads byte-for-byte and ships as base64.
  let bodyBase64: string | undefined;
  if (args.dataBinary !== null) {
    if (args.dataBinary.startsWith("@")) {
      bodyBase64 = readFileSync(args.dataBinary.slice(1)).toString("base64");
    } else {
      bodyBase64 = Buffer.from(args.dataBinary, "utf8").toString("base64");
    }
  } else if (args.data !== null && args.data.startsWith("@")) {
    args.data = readFileSync(args.data.slice(1), "utf8");
  }
  return {
    url: args.url,
    method: args.method,
    headers,
    params: args.params.length > 0 ? args.params : undefined,
    bodyBase64,
    browser: args.browser,
    profiles: args.profiles,
    includeExpired: args.includeExpired,
    body: bodyBase64 === undefined ? args.data : null,
    followRedirects: args.follow,
    maxRedirects: args.maxRedirects,
    timeoutMs: args.timeoutSec * 1000,
    saveTo: args.output ?? undefined,
  };
}

function formatText(response: ProxyResponse): string {
  const lines = [`HTTP ${response.status} ${response.statusText}`.trimEnd(), `url: ${response.url}`];
  for (const [name, value] of Object.entries(response.headers)) {
    lines.push(`${name}: ${value}`);
  }
  if (response.setCookieCount > 0) {
    lines.push(`(set-cookie dropped: ${response.setCookieCount})`);
  }
  lines.push("");
  if (response.body !== null) lines.push(response.body);
  else if (response.bodyBase64 !== null) lines.push(`(binary body, base64) ${response.bodyBase64}`);
  else if (response.bytes > 0) lines.push(`(${response.bytes} bytes${response.truncated ? ", truncated" : ""})`);
  if (response.redirectChain.length > 0) {
    lines.push(`# redirects: ${response.redirectChain.map((r) => `${r.status} -> ${r.location}`).join(" | ")}`);
  }
  return lines.join("\n");
}

async function runSend(args: CliArgs): Promise<number> {
  const response = await executeProxiedRequest(specFor(args));
  if (args.format === "text") {
    process.stdout.write(`${formatText(response)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
  }
  return response.status < 400 ? 0 : 1;
}

async function runServe(args: CliArgs): Promise<number> {
  const server = await startServer({ port: args.port, tokenFile: args.tokenFile, rotateToken: args.rotateToken });
  process.stdout.write(`read-cookies daemon listening on http://127.0.0.1:${server.port}\n`);
  process.stdout.write(`bearer token file: ${server.tokenFile}\n`);
  process.stdout.write(`API docs: docs/api.md — send Authorization: Bearer $(cat ${server.tokenFile})\n`);
  process.stdout.write("press Ctrl-C to stop\n");
  return await new Promise<number>((resolve) => {
    const shutdown = (): void => {
      void server.close().then(() => resolve(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function main(): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    throw err;
  }
  if (args.help || args.command === "") {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    if (args.command === "list") {
      const reports = await runList(args);
      process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
      return reports.some((r) => r.detected) ? 0 : 1;
    }

    if (args.command === "send") {
      return await runSend(args);
    }

    if (args.command === "serve") {
      return await runServe(args);
    }

    const groups = await runCookies(args);
    const total = groups.reduce((n, g) => n + (args.countOnly ? (g.count ?? 0) : g.cookies.length), 0);
    const errors = groups.flatMap((g) => g.errors);
    if (args.countOnly || args.format === "json") {
      process.stdout.write(`${JSON.stringify({ total, errors, browsers: groups }, null, 2)}\n`);
    } else if (args.format === "header") {
      const out = toHeader(groups);
      if (out !== "") process.stdout.write(`${out}\n`);
    } else {
      const out = toNetscape(groups);
      if (out !== "") process.stdout.write(`${out}\n`);
    }
    if (total === 0 && errors.length > 0) return 1;
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    throw err;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  });

export {};
