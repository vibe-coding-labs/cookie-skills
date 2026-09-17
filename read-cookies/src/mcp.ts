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
import { executeProxiedRequest, type ProxyRequestSpec } from "./httpproxy.ts";
import { countCookies } from "./server.ts";
import { loadPolicy, evaluate, tokenFingerprint, type Policy } from "./policy.ts";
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

export interface McpContext {
  policy: Policy;
  audit: AuditLog;
  gather: Parameters<typeof executeProxiedRequest>[1];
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
      const verdict = evaluate(policy, ADMIN, true, new URL(spec.url).hostname);
      if (verdict.verdict === "deny") return Promise.reject(new Error(`policy denied: ${verdict.reason}`));
      return executeProxiedRequest(spec, ctx.gather).then((result) => {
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
      return executeProxiedRequest({
        url, browser: typeof args.browser === "string" ? args.browser : "all",
        followRedirects: args.followRedirects === true, redactResponse: true,
      }, ctx.gather, null, { redactAll: true }).then((response) => {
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
        capabilities: { tools: {} },
        serverInfo: { name: "read-cookies", version: "1.0.0" },
      });
    case "ping":
      return respond({});
    case "tools/list":
      return respond({ tools: toolDefinitions() });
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
