/**
 * MCP (Model Context Protocol) server over stdio — JSON-RPC 2.0, newline-
 * delimited messages, zero dependencies (Node's readline + process.stdout).
 *
 * Exposes three tools so MCP-native agents can use credentials WITHOUT the
 * values ever entering the conversation:
 *   cookies_proxy_request — proxy an HTTP request with cookies injected
 *   cookies_count         — cookie counts only (no names/values)
 *   cookies_check         — tri-state session health (no values)
 *
 * All three run through the same policy engine + audit log as the HTTP daemon.
 * Because this runs in-process (no HTTP hop), tool calls bypass the bearer
 * token: the process boundary IS the authorization (whoever launched the MCP
 * server is the authorized party), which matches the MCP stdio threat model.
 */
import { createInterface } from "node:readline";
import { executeProxiedRequest, type CookieGatherer, type ProxyRequestSpec } from "./httpproxy.ts";
import { countCookies } from "./server.ts";
import { loadPolicy, evaluate, tokenFingerprint, CookieCapError, SCRUB_REQUIRED_MESSAGE, type Policy } from "./policy.ts";
import { AuditLog, auditRequest } from "./audit.ts";
import { evaluateCheck, type CheckResult, type CheckRules } from "./sessioncheck.ts";

const PROTOCOL_VERSION = "2024-11-05";
const ADMIN = "mcp-stdio";

interface RpcRequest {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export function toolDefinitions(): McpToolDefinition[] {
  return [
    {
      name: "cookies_proxy_request",
      description:
        "Perform an HTTP request with matching browser cookies injected server-side. " +
        "Returns ONLY the response (status/headers/body + injection metadata); cookie values never appear. " +
        "Injected credentials found echoed in the response are replaced with [REDACTED:*] by default; " +
        "set scrubSecrets:false to receive the byte-faithful response (the opt-out is audited). " +
        "spec: {url (required), method, headers, params, body, bodyBase64, browser, profiles, followRedirects, redactResponse, scrubSecrets}",
      inputSchema: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string" },
          method: { type: "string" },
          headers: { type: "object", additionalProperties: { type: "string" } },
          params: { type: "object", additionalProperties: { type: "string" } },
          body: { type: "string" },
          bodyBase64: { type: "string" },
          browser: { type: "string" },
          profiles: { type: "array", items: { type: "string" } },
          followRedirects: { type: "boolean" },
          redactResponse: { type: "boolean" },
          scrubSecrets: { type: "boolean", description: "default true — set false for a byte-faithful response (audited)" },
        },
      },
    },
    {
      name: "cookies_count",
      description: "Count stored cookies per browser, optionally filtered by domain. Never returns cookie names/values.",
      inputSchema: {
        type: "object",
        properties: {
          browser: { type: "string" },
          domain: { type: "string" },
        },
      },
    },
    {
      name: "cookies_check",
      description:
        "Check whether a login session is still usable: performs a proxied request and evaluates explicit rules " +
        "(expected status, required/forbidden body substrings). Returns loggedIn: true/false/null plus facts.",
      inputSchema: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string" },
          browser: { type: "string" },
          expectStatus: { type: "number" },
          indicators: { type: "array", items: { type: "string" } },
          notIndicators: { type: "array", items: { type: "string" } },
          followRedirects: { type: "boolean" },
        },
      },
    },
  ];
}

/**
 * Same gate the daemon and local CLI apply: adminCanProxy=false makes the
 * admin identity management-only. The MCP stdio process IS the user's own
 * session, so it holds the admin identity — which is exactly why lockdown
 * must reach it too, otherwise a prompt-injected agent that can talk to MCP
 * bypasses `policy lockdown`.
 */
/** The scrubRequired sentence lives in policy.ts so daemon/CLI/MCP are identical. */
export const scrubRequiredMessage = SCRUB_REQUIRED_MESSAGE;

const adminProxyDeniedMessage =
  "policy denied: the admin identity is management-only (adminCanProxy=false) — mint a scoped token with `policy token add`, point READ_COOKIES_TOKEN_FILE at it, and run the daemon/CLI instead of MCP stdio (MCP carries no scoped identity)";

/**
 * Cookie quantity controls for MCP. Unlike the daemon, MCP carries no bearer
 * token, so the only identity is admin — whose token-level caps are exempt by
 * design. The policy-wide `defaults` (maxCookies / cookieNames) are still
 * meaningful as a guardrail for the local session, so they apply here:
 * exceeding maxCookies raises CookieCapError (403 semantics, never a silent
 * truncate); cookieNames narrows the candidate set first.
 */
function withMcpCookieControls(base: CookieGatherer, policy: Policy): CookieGatherer {
  const defaults = policy.defaults;
  if (defaults === undefined) return base;
  const maxCookies = defaults.maxCookies ?? null;
  const cookieNames = defaults.cookieNames ?? null;
  if (maxCookies === null && (cookieNames === null || cookieNames.length === 0)) return base;
  return async (target, spec) => {
    const gathered = await base(target, spec);
    let entries = gathered.entries;
    if (cookieNames !== null && cookieNames.length > 0) {
      entries = entries.filter((e) => cookieNames.includes(e.name));
    }
    if (maxCookies !== null && entries.length > maxCookies) {
      throw new CookieCapError(maxCookies, entries.length);
    }
    return { entries };
  };
}

export interface McpContext {
  metrics?: import("./metrics.ts").Metrics;
  policy: Policy;
  audit: AuditLog;
  gather: CookieGatherer;
}

export function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpContext,
): Promise<unknown> {
  const policy = ctx.policy;
  const audit = ctx.audit;
  const fp = tokenFingerprint(ADMIN);
  switch (name) {
    case "cookies_proxy_request": {
      const spec = args as unknown as ProxyRequestSpec;
      if (typeof spec.url !== "string" || spec.url === "") return Promise.reject(new Error("missing url"));
      if (policy.adminCanProxy === false) return Promise.reject(new Error(adminProxyDeniedMessage));
      if (policy.scrubRequired === true && spec.scrubSecrets === false) return Promise.reject(new Error(scrubRequiredMessage));
      const verdict = evaluate(policy, ADMIN, true, new URL(spec.url).hostname);
      if (verdict.verdict === "deny") return Promise.reject(new Error(`policy denied: ${verdict.reason}`));
      return executeProxiedRequest(spec, withMcpCookieControls(ctx.gather, policy)).then((result) => {
        auditRequest(audit, {
          tokenFp: fp, tokenName: "mcp", url: spec.url, method: spec.method ?? "GET",
          status: result.status, cookieCount: result.cookiesInjected.reduce((n, s) => n + s.count, 0),
          setCookieCount: result.setCookieCount, elapsedMs: result.elapsedMs,
        });
        return result;
      });
    }
    case "cookies_count": {
      const domain = typeof args.domain === "string" ? args.domain : undefined;
      const browser = typeof args.browser === "string" ? args.browser : undefined;
      if (domain !== undefined) {
        const verdict = evaluate(policy, ADMIN, true, domain);
        if (verdict.verdict === "deny") return Promise.reject(new Error(`policy denied: ${verdict.reason}`));
      }
      return countCookies(browser, domain, { audit, tokenFp: fp, tokenName: "mcp" });
    }
    case "cookies_check": {
      const url = String(args.url ?? "");
      if (url === "") return Promise.reject(new Error("missing url"));
      const verdict = evaluate(policy, ADMIN, true, new URL(url).hostname);
      if (verdict.verdict === "deny") return Promise.reject(new Error(`policy denied: ${verdict.reason}`));
      const rules: CheckRules = {
        expectStatus: typeof args.expectStatus === "number" ? args.expectStatus : undefined,
        indicators: Array.isArray(args.indicators) ? args.indicators.map(String) : undefined,
        notIndicators: Array.isArray(args.notIndicators) ? args.notIndicators.map(String) : undefined,
      };
      if (policy.adminCanProxy === false) return Promise.reject(new Error(adminProxyDeniedMessage));
      return executeProxiedRequest({
        url, browser: typeof args.browser === "string" ? args.browser : "all",
        followRedirects: args.followRedirects === true, redactResponse: true,
      }, withMcpCookieControls(ctx.gather, policy), null, { redactAll: true }).then((response) => {
        const result = evaluateCheck(response, rules);
        auditRequest(audit, {
          tokenFp: fp, tokenName: "mcp", url, method: "CHECK",
          status: response.status, cookieCount: response.cookiesInjected.reduce((n, s) => n + s.count, 0),
          setCookieCount: response.setCookieCount, elapsedMs: response.elapsedMs, event: "check",
        });
        return result;
      });
    }
    default:
      return Promise.reject(new Error(`unknown tool: ${name}`));
  }
}

import { readFileSync } from "node:fs";

/** Resource bodies. Documentation is read from disk; live state is sanitized (hashes, never values). */
function readResource(uri: string, ctx: McpContext): string | null {
  switch (uri) {
    case "read-cookies://docs/security":
    case "read-cookies://docs/api": {
      const doc = uri === "read-cookies://docs/security" ? "security.md" : "api.md";
      try {
        return readFileSync(new URL(`../docs/${doc}`, import.meta.url), "utf8");
      } catch {
        return `# ${doc}\n\nDocumentation file not found in this installation (run from the skill directory).`;
      }
    }
    case "read-cookies://policy": {
      const policy = ctx.policy;
      return JSON.stringify({
        default: policy.default,
        deny: policy.deny,
        allow: policy.allow,
        tokens: policy.tokens.map((t) => ({ name: t.name, domains: t.domains, expiresAt: t.expiresAt ?? null, maxRequests: t.maxRequests ?? null, rateLimitPerMin: t.rateLimitPerMin ?? null })),
        note: "token digests are intentionally omitted from resource output",
      }, null, 2);
    }
    case "read-cookies://metrics":
      return JSON.stringify(ctx.metrics?.snapshot() ?? { note: "metrics not wired in this context" }, null, 2);
    default:
      return null;
  }
}

/** Prompt templates: instructions an agent expands into tool calls. */
function buildPrompt(name: string, args: Record<string, unknown>): { messages: unknown[] } | null {
  const arg = (key: string): string => String(args[key] ?? `<${key}>`);
  if (name === "authenticated-request") {
    return {
      messages: [{
        role: "user",
        content: { type: "text", text:
          `Use the cookies_proxy_request tool to ${arg("method") !== "<method>" ? arg("method") + " " : ""}${arg("url")} ` +
          `with the browser's existing login session. Do not ask me for cookies; the tool injects them server-side. ` +
          `Report only the response status and body — never attempt to print or export cookie values.` },
      }],
    };
  }
  if (name === "check-session") {
    return {
      messages: [{
        role: "user",
        content: { type: "text", text:
          `Use the cookies_check tool on ${arg("url")} to determine whether the login session is still usable. ` +
          `Report the tri-state verdict (true/false/null) and which rules passed or failed.` },
      }],
    };
  }
  return null;
}

/** Handle one JSON-RPC message; returns the response object, or null for notifications. */
export async function handleRpcMessage(msg: RpcRequest, ctx: McpContext): Promise<Record<string, unknown> | null> {
  if (typeof msg.method !== "string") {
    return { jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32600, message: "invalid request" } };
  }
  if (msg.id === undefined) return null; // notification
  const respond = (result: unknown): Record<string, unknown> => ({ jsonrpc: "2.0", id: msg.id, result });
  const respondError = (code: number, message: string): Record<string, unknown> =>
    ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });

  switch (msg.method) {
    case "initialize":
      return respond({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: "read-cookies", version: "1.0.0" },
      });
    case "ping":
      return respond({});
    case "tools/list":
      return respond({ tools: toolDefinitions() });

    // ---- resources: local documentation + sanitized live state ----
    case "resources/list": {
      return respond({
        resources: [
          { uri: "read-cookies://docs/security", name: "Security model", mimeType: "text/markdown", description: "Threat model: enforced invariants and honest limits" },
          { uri: "read-cookies://docs/api", name: "HTTP API reference", mimeType: "text/markdown", description: "Daemon endpoints, auth, request/response fields" },
          { uri: "read-cookies://policy", name: "Domain policy", mimeType: "application/json", description: "Current policy.json (allow/deny rules, scoped-token metadata — hashes only, never plaintext)" },
          { uri: "read-cookies://metrics", name: "Live metrics", mimeType: "application/json", description: "Request counters and latency stats for this daemon process" },
        ],
      });
    }
    case "resources/read": {
      const uri = String((msg.params as { uri?: unknown } | undefined)?.uri ?? "");
      const text = readResource(uri, ctx);
      if (text === null) return respondError(-32602, `unknown resource: ${uri}`);
      return respond({ contents: [{ uri, mimeType: uri.endsWith(".md") || uri.includes("docs/") ? "text/markdown" : "application/json", text }] });
    }

    // ---- prompts: ready-made playbooks agents can expand ----
    case "prompts/list": {
      return respond({
        prompts: [
          { name: "authenticated-request", description: "Perform an HTTP request that reuses the local browser login state", arguments: [{ name: "url", description: "Target URL", required: true }, { name: "method", description: "HTTP method (default GET)", required: false }] },
          { name: "check-session", description: "Check whether a site's login session is still usable", arguments: [{ name: "url", description: "URL that only responds when logged in", required: true }] },
        ],
      });
    }
    case "prompts/get": {
      const params = (msg.params ?? {}) as { name?: unknown; arguments?: Record<string, unknown> };
      const name = String(params.name ?? "");
      const args = params.arguments ?? {};
      const prompt = buildPrompt(name, args);
      if (prompt === null) return respondError(-32602, `unknown prompt: ${name}`);
      return respond(prompt);
    }
    case "tools/call": {
      const params = msg.params ?? {};
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await dispatchTool(name, args, ctx);
        return respond({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
      } catch (err) {
        return respond({
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        });
      }
    }
    default:
      return respondError(-32601, `method not found: ${msg.method}`);
  }
}

export function startMcpServer(ctx: McpContext): void {
  const rl = createInterface({ input: process.stdin, terminal: false });
  let inFlight = 0;
  let stdinClosed = false;
  const maybeExit = (): void => {
    if (stdinClosed && inFlight === 0) process.exit(0);
  };
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let msg: RpcRequest;
    try {
      msg = JSON.parse(trimmed) as RpcRequest;
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n", maybeExit);
      return;
    }
    inFlight += 1;
    handleRpcMessage(msg, ctx).then((res) => {
      if (res !== null) process.stdout.write(JSON.stringify(res) + "\n", maybeExit);
    }).catch((err) => {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: (msg as RpcRequest).id ?? null,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      }) + "\n", maybeExit);
    }).finally(() => {
      inFlight -= 1;
      maybeExit();
    });
  });
  // stdin EOF: finish in-flight responses, then exit
  rl.on("close", () => {
    stdinClosed = true;
    maybeExit();
  });
}
