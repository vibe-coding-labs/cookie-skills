/**
 * Session keep-alive: periodic light requests through the proxy to keep login
 * sessions fresh (sites renew rolling-expiry cookies on activity). Configured
 * jobs persist in ~/.read-cookies/keepalive.json; the daemon runs them while
 * it is alive. Every run is audited. Failures back off (interval x2, max 6h)
 * instead of hammering a site that is down.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { executeProxiedRequest, type ProxyResponse } from "./httpproxy.ts";
import { evaluateCheck, type CheckRules, type CheckResult } from "./sessioncheck.ts";

export interface KeepaliveJob {
  name: string;
  url: string;
  browser: string;
  /** minutes between runs */
  intervalMinutes: number;
  /** session check rules */
  expectStatus?: number;
  indicators?: string[];
  notIndicators?: string[];
  /** internal scheduling state */
  lastRunAt?: string | null;
  lastStatus?: "ok" | "fail" | "error";
  lastError?: string | null;
  consecutiveErrors?: number;
}

export interface KeepaliveConfig {
  version: 1;
  jobs: KeepaliveJob[];
}

export const DEFAULT_KEEPALIVE_FILE = join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "keepalive.json");

export function loadConfig(file: string = DEFAULT_KEEPALIVE_FILE): KeepaliveConfig {
  if (!existsSync(file)) return { version: 1, jobs: [] };
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<KeepaliveConfig>;
  return { version: 1, jobs: (raw.jobs ?? []).map(normalizeJob) };
}

export function saveConfig(config: KeepaliveConfig, file: string = DEFAULT_KEEPALIVE_FILE): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
}

function normalizeJob(raw: Partial<KeepaliveJob> & { name: string; url: string }): KeepaliveJob {
  return {
    name: raw.name,
    url: raw.url,
    browser: raw.browser ?? "all",
    intervalMinutes: Math.max(5, raw.intervalMinutes ?? 30),
    expectStatus: raw.expectStatus,
    indicators: raw.indicators,
    notIndicators: raw.notIndicators,
    lastRunAt: raw.lastRunAt ?? null,
    lastStatus: raw.lastStatus,
    lastError: raw.lastError ?? null,
    consecutiveErrors: raw.consecutiveErrors ?? 0,
  };
}

export function addJob(config: KeepaliveConfig, job: KeepaliveJob): KeepaliveConfig {
  if (config.jobs.some((j) => j.name === job.name)) {
    throw new Error(`keepalive job "${job.name}" already exists`);
  }
  if (!/^https?:\/\//.test(job.url)) throw new Error("keepalive url must be http(s)");
  return { ...config, jobs: [...config.jobs, job] };
}

export function removeJob(config: KeepaliveConfig, name: string): KeepaliveConfig {
  return { ...config, jobs: config.jobs.filter((j) => j.name !== name) };
}

/** Effective delay before the next run: interval, doubled on error streaks, capped at 6h. */
export function nextDelayMinutes(job: KeepaliveJob): number {
  const errors = job.consecutiveErrors ?? 0;
  const backoff = Math.pow(2, Math.min(errors, 5));
  return Math.min(job.intervalMinutes * backoff, 360);
}

export function isDue(job: KeepaliveJob, now = new Date()): boolean {
  if (job.lastRunAt === null || job.lastRunAt === undefined) return true;
  const elapsed = (now.getTime() - new Date(job.lastRunAt).getTime()) / 60000;
  return elapsed >= nextDelayMinutes(job);
}

export function rulesFor(job: KeepaliveJob): CheckRules {
  return { expectStatus: job.expectStatus, indicators: job.indicators, notIndicators: job.notIndicators };
}

/** Run one job through the proxy; returns the check result and updated job state. */
export async function runJob(job: KeepaliveJob): Promise<{ result: CheckResult; job: KeepaliveJob }> {
  try {
    const response = await executeProxiedRequest({
      url: job.url,
      browser: job.browser,
      followRedirects: true,
      redactResponse: true,
    });
    const result = evaluateCheck(response, rulesFor(job));
    const next: KeepaliveJob = {
      ...job,
      lastRunAt: new Date().toISOString(),
      lastStatus: result.loggedIn === false ? "fail" : "ok",
      lastError: result.failed.length > 0 ? result.failed.join(", ") : null,
      consecutiveErrors: result.loggedIn === false ? (job.consecutiveErrors ?? 0) + 1 : 0,
    };
    return { result, job: next };
  } catch (err) {
    const next: KeepaliveJob = {
      ...job,
      lastRunAt: new Date().toISOString(),
      lastStatus: "error",
      lastError: err instanceof Error ? err.message : String(err),
      consecutiveErrors: (job.consecutiveErrors ?? 0) + 1,
    };
    return {
      result: {
        url: job.url, finalUrl: job.url, httpStatus: 0, redirects: 0, loggedIn: null,
        matched: [], failed: [next.lastError ?? "error"],
        facts: { contentType: null, setCookieCount: 0, bytes: 0, cookiesInjected: [], errors: [next.lastError ?? "error"] },
      },
      job: next,
    };
  }
}

/**
 * Scheduler loop for the daemon: every minute, run all due jobs (sequentially),
 * persist updated state, and call the provided audit hook.
 */
export function startScheduler(
  file: string,
  hooks: { onResult: (job: KeepaliveJob, result: CheckResult) => void },
): () => void {
  const timer = setInterval(() => {
    void (async () => {
      const config = loadConfig(file);
      let changed = false;
      for (let i = 0; i < config.jobs.length; i++) {
        const job = config.jobs[i] as KeepaliveJob;
        if (!isDue(job)) continue;
        const { result, job: updated } = await runJob(job);
        config.jobs[i] = updated;
        changed = true;
        hooks.onResult(updated, result);
      }
      if (changed) saveConfig(config, file);
    })();
  }, 60_000);
  return () => clearInterval(timer);
}

export type { ProxyResponse };
