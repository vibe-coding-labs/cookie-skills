/**
 * read-cookies CLI — lets an AI agent read cookies stored by the browsers on
 * this macOS machine. Zero runtime dependencies: run with
 * `node src/cli.ts <command> [options]` (Node >= 22.18).
 *
 * Commands:
 *   list                      detect browsers/profiles and count cookies
 *   cookies [options]         extract cookie values
 * Options:
 *   --browser <key|all>       chrome, edge, brave, arc, firefox, safari, ... (default: all)
 *   --domain <host>           host suffix match, repeatable
 *   --name <cookie-name>      exact name match, repeatable
 *   --profile <name>          profile-dir filter, repeatable
 *   --format <json|header|netscape>  output format (default: json)
 *   --expired                 include expired cookies
 *   --redact                  mask cookie values (shape without secrets)
 *   --limit <n>               max cookies per profile (default: 1000, newest first)
 *   --count                   print match counts only, no decryption (no keychain prompt)
 *   --help
 */
import type { BrowserReport, CookieEntry, CookieGroup, ExtractOptions } from "./types.ts";
import { BROWSERS, findBrowser, chromiumCookieDbPaths } from "./browsers.ts";
import { countChromiumCookies, extractChromiumCookies, countChromiumCookiesMatching } from "./chromium.ts";
import { firefoxProfileDbPaths, countFirefoxCookies, extractFirefoxCookies } from "./firefox.ts";
import { safariCookiePath, countSafariCookies, extractSafariCookies } from "./safari.ts";

interface CliArgs {
  command: string;
  browser: string;
  domains: string[];
  names: string[];
  profiles: string[];
  format: "json" | "header" | "netscape";
  includeExpired: boolean;
  redact: boolean;
  limit: number;
  countOnly: boolean;
  help: boolean;
}

const USAGE = `read-cookies — read cookies stored by local browsers on this Mac (for AI agents)

Usage:
  node src/cli.ts list [options]
  node src/cli.ts cookies [options]

Options:
  --browser <key|all>    browser to read: chrome, edge, brave, arc, opera, vivaldi,
                         chromium, firefox, safari, ... or "all" (default: all)
  --domain <host>        match cookie host by suffix (repeatable)
  --name <name>          exact cookie name match (repeatable)
  --profile <name>       profile directory filter (repeatable)
  --format <type>        json (default) | header (Cookie: k=v; ...) | netscape (curl -b)
  --expired              include expired cookies
  --redact               mask values as redacted(len=N)
  --limit <n>            max cookies per profile, newest first (default: 1000)
  --count                counts only; never decrypts, never touches the Keychain
  --help                 show this help

Examples:
  node src/cli.ts list
  node src/cli.ts cookies --browser chrome --domain github.com --format header
  node src/cli.ts cookies --browser firefox --domain example.com --name session --format json

Notes:
  * Chromium browsers keep their cookie key in the macOS Keychain: the first
    decryption run pops a consent dialog — the user must click "Always Allow".
    Use --count to inspect without triggering it.
  * Safari requires Full Disk Access for the host terminal app.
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
        if (fmt !== "json" && fmt !== "header" && fmt !== "netscape") {
          throw new UsageError(`unknown --format "${fmt}" (expected json|header|netscape)`);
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
      throw new UsageError("missing command (list | cookies)");
    }
    const cmd = positional[0] ?? "";
    if (cmd !== "list" && cmd !== "cookies") {
      throw new UsageError(`unknown command "${cmd}" (expected list | cookies)`);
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
