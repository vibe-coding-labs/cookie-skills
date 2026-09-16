import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const RC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("mcp: initialize, tools/list, tools/call over stdio", async () => {
  const child = spawn(process.execPath, [join(RC_DIR, "src", "cli.ts"), "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines: string[] = [];
  let pending = "";
  child.stdout.on("data", (d: Buffer) => {
    pending += d.toString();
    let idx: number;
    while ((idx = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, idx).trim();
      pending = pending.slice(idx + 1);
      if (line !== "") lines.push(line);
    }
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

  const send = (obj: unknown): void => { child.stdin.write(JSON.stringify(obj) + "\n"); };
  const waitLine = async (): Promise<Record<string, unknown>> => {
    const start = Date.now();
    while (lines.length === 0) {
      if (Date.now() - start > 15000) throw new Error("mcp timeout; stderr: " + stderr.slice(0, 300));
      await new Promise((r) => setTimeout(r, 25));
    }
    return JSON.parse(lines.shift() ?? "{}") as Record<string, unknown>;
  };

  try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const init = await waitLine();
    const initResult = init.result as { protocolVersion: string; serverInfo: { name: string } };
    assert.equal(initResult.serverInfo.name, "read-cookies");
    send({ jsonrpc: "2.0", method: "notifications/initialized" }); // notification: no response

    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = await waitLine();
    const toolResult = tools.result as { tools: { name: string }[] };
    const names = toolResult.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["cookies_check", "cookies_count", "cookies_proxy_request"]);

    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "cookies_count", arguments: { browser: "chrome", domain: "github.com" } } });
    const count = await waitLine();
    const content = (count.result as { content: { type: string; text: string }[] }).content ?? [];
    assert.equal(content[0]?.type, "text");
    assert.ok((content[0]?.text ?? "").includes('"total"'));

    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nonexistent", arguments: {} } });
    const errResp = await waitLine();
    const errResult = errResp.result as { isError?: boolean; content: { text: string }[] };
    assert.equal(errResult.isError, true, "unknown tool surfaces as isError result");
    assert.ok(errResult.content[0]?.text.includes("unknown tool"));
  } finally {
    child.kill("SIGTERM");
  }
});
