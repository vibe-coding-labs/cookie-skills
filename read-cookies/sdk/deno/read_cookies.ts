// read-cookies SDK for Deno/TypeScript (native fetch).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   const c = new ReadCookiesClient();
//   console.log(await c.request({ url: "https://api.github.com/user" }));
const DEFAULT_BASE = Deno.env.get("READ_COOKIES_BASE_URL") ?? "http://127.0.0.1:7666";
const DEFAULT_TOKEN_FILE = Deno.env.get("READ_COOKIES_TOKEN_FILE") ?? `${Deno.env.get("HOME")}/.read-cookies/token`;

export class ReadCookiesClient {
  readonly base: string;
  readonly token: string;

  constructor({ base, token }: { base?: string; token?: string } = {}) {
    this.base = base ?? DEFAULT_BASE;
    this.token = token ?? Deno.env.get("READ_COOKIES_TOKEN") ?? Deno.readTextFileSync(DEFAULT_TOKEN_FILE).trim();
  }

  /** Proxy an HTTP request with matching browser cookies injected server-side. */
  async request(spec: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post("/v1/request", spec);
  }

  /** Cookie counts only (never names/values). */
  async count(spec: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return this.post("/v1/cookies/count", spec);
  }

  private async post(path: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(this.base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
      body: JSON.stringify(payload),
    });
    const body = await res.text();
    if (res.status !== 200) throw new Error(`read-cookies API ${res.status}: ${body}`);
    return JSON.parse(body);
  }
}
