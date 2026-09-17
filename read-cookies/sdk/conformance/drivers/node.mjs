// Conformance driver: node SDK. Env: BASE, TOKEN, UPSTREAM, CASES_FILE.
import { ReadCookiesClient } from "../../node/read-cookies-client.mjs";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE, TOKEN = process.env.TOKEN, UP = process.env.UPSTREAM;
const { secret, cases } = JSON.parse(readFileSync(process.env.CASES_FILE, "utf8"));
const client = new ReadCookiesClient({ baseUrl: BASE, token: TOKEN });
let fails = 0;

async function rawStatus(path, method = "GET", auth) {
  const headers = {};
  if (auth !== undefined) headers.authorization = auth;
  const res = await fetch(BASE + path, { method, headers, body: method === "POST" ? "{}" : undefined });
  await res.arrayBuffer();
  return res.status;
}

for (const c of cases) {
  const spec = JSON.parse(JSON.stringify(c.spec).replaceAll("@up", UP));
  const exp = c.expect ?? {};
  let ok = true;
  try {
    let r;
    if (c.kind === "count") {
      r = await client.count(spec);
      if (exp.totalIsInteger) ok = ok && Number.isInteger(r.total);
    } else {
      if (c.kind === "scrub-off") spec.scrubSecrets = false;
      r = await client.request(spec);
      if (exp.status !== undefined) ok = ok && r.status === exp.status;
      if (exp.redirectsGte !== undefined) ok = ok && (r.redirectChain?.length ?? 0) >= exp.redirectsGte;
      if (exp.redirects !== undefined) ok = ok && (r.redirectChain?.length ?? 0) === exp.redirects;
      const body = r.body ?? "";
      if (exp.bodyContains !== undefined) ok = ok && body.includes(exp.bodyContains.replace("@secret", secret));
      if (exp.bodyNotContains !== undefined) ok = ok && !body.includes(secret);
      if (exp.redactedGte !== undefined) ok = ok && (r.redactedOccurrences ?? 0) >= exp.redactedGte;
      if (exp.urlContains !== undefined) ok = ok && (r.url ?? "").includes(exp.urlContains);
    }
    if (c.id === "protocol-401-no-token") ok = (await rawStatus("/v1/request", "POST")) === 401;
    if (c.id === "protocol-401-bad-token") ok = (await rawStatus("/v1/request", "POST", "Bearer wrong")) === 401;
  } catch (e) {
    console.log(`FAIL ${c.id} exception ${e?.message ?? e}`); fails += 1; continue;
  }
  console.log(ok ? `PASS ${c.id}` : `FAIL ${c.id}`);
  if (!ok) fails += 1;
}
process.exit(fails ? 1 : 0);
