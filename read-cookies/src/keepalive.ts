/**
 * Session keep-alive: periodic light requests through the proxy to keep login
 * sessions fresh (sites renew rolling-expiry cookies on activity). Configured
 * jobs persist in ~/.read-cookies/keepalive.json; the daemon runs them while
 * it is alive. Every run is audited. Failures back off (interval x2, max 6h)
 * instead of hammering a site that is down.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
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
  /** ISO timestamp of the last alert actually sent (cooldown bookkeeping) */
  lastAlertAt?: string | null;
}

export interface KeepaliveAlertConfig {
  /** POST the failure JSON to this URL (5s timeout, best-effort) */
  url?: string;
  /** run this argv with the failure JSON on stdin (best-effort) */
  command?: string[];
  /** alert on transition ok->fail AND on every Nth consecutive failure (default 5) */
  alertEvery?: number;
  /** minimum minutes between two alerts for the same job (default 0 = off) */
  cooldownMinutes?: number;
}

export interface KeepaliveConfig {
  version: 1;
  jobs: KeepaliveJob[];
  alert?: KeepaliveAlertConfig;
}

/** One execution record per job; kept as a ring buffer (newest last). */
export interface KeepaliveHistoryEntry {
  ts: string;
  job: string;
  status: "ok" | "fail" | "error";
  loggedIn: boolean | null;
  durationMs: number;
  detail: string;
  /** "ok" when the alert hook ran without error; undefined when no alert was due */
  alert?: "ok" | "error";
  alertError?: string;
}

export const DEFAULT_KEEPALIVE_FILE = join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "keepalive.json");
export const DEFAULT_KEEPALIVE_HISTORY_FILE = join(process.env.READ_COOKIES_HOME ?? join(homedir(), ".read-cookies"), "keepalive-history.json");
/** Ring-buffer length per job. */
export const HISTORY_CAP = 50;

export function loadConfig(file: string = DEFAULT_KEEPALIVE_FILE): KeepaliveConfig {
  if (!existsSync(file)) return { version: 1, jobs: [] };
  let raw: Partial<KeepaliveConfig>;
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Partial<KeepaliveConfig>;
  } catch {
    // A corrupt config must not crash the daemon scheduler; treat as empty.
    return { version: 1, jobs: [] };
  }
  return {
    version: 1,
    jobs: (raw.jobs ?? []).map(normalizeJob),
    alert: normalizeAlert(raw.alert),
  };
}

function normalizeAlert(raw: Partial<KeepaliveAlertConfig> | undefined): KeepaliveAlertConfig | undefined {
  if (raw === undefined) return undefined;
  return {
    url: typeof raw.url === "string" && raw.url !== "" ? raw.url : undefined,
    command: Array.isArray(raw.command) ? raw.command.map(String) : undefined,
    alertEvery: typeof raw.alertEvery === "number" && raw.alertEvery > 0 ? Math.floor(raw.alertEvery) : 5,
  };
}

export function loadHistory(file: string = DEFAULT_KEEPALIVE_HISTORY_FILE): Record<string, KeepaliveHistoryEntry[]> {
  if (!existsSync(file)) return {};
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, KeepaliveHistoryEntry[]>;
    return typeof raw === "object" && raw !== null ? raw : {};
  } catch {
    return {};
  }
}

export function appendHistory(history: Record<string, KeepaliveHistoryEntry[]>, entry: KeepaliveHistoryEntry, cap = HISTORY_CAP): Record<string, KeepaliveHistoryEntry[]> {
  const ring = history[entry.job] ?? [];
  const next = [...ring, entry].slice(-cap);
  return { ...history, [entry.job]: next };
}

export function saveHistory(history: Record<string, KeepaliveHistoryEntry[]>, file: string = DEFAULT_KEEPALIVE_HISTORY_FILE): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(history, null, 2) + "\n", { mode: 0o600 });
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
export async function runJob(job: KeepaliveJob): Promise<{ result: CheckResult; job: KeepaliveJob; durationMs: number }> {
  const started = Date.now();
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
    return { result, job: next, durationMs: Date.now() - started };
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
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Decide whether this run should page the alert hook: on the ok->fail
 * transition (consecutiveErrors === 1) and on every alertEvery-th further
 * consecutive failure (default 5) so a long outage pings periodically without
 * spamming every interval. A cooldown window (alert.cooldownMinutes) further
 * suppresses re-alerts for the same job regardless of cadence.
 */
export function shouldAlert(job: KeepaliveJob, alert?: KeepaliveAlertConfig, now = Date.now()): boolean {
  const failures = job.consecutiveErrors ?? 0;
  if (failures <= 0) return false;
  const every = Math.max(1, alert?.alertEvery ?? 5);
  if (!(failures === 1 || failures % every === 0)) return false;
  const cooldownMinutes = alert?.cooldownMinutes ?? 0;
  if (cooldownMinutes > 0 && job.lastAlertAt !== undefined && job.lastAlertAt !== null) {
    const elapsedMs = now - Date.parse(job.lastAlertAt);
    if (Number.isFinite(elapsedMs) && elapsedMs < cooldownMinutes * 60_000) return false;
  }
  return true;
}

/** Deliver a failure notification; returns an error string on failure, null on success. */
export async function sendAlert(alert: KeepaliveAlertConfig, payload: KeepaliveHistoryEntry): Promise<string | null> {
  const body = JSON.stringify(payload);
  try {
    if (alert.url !== undefined) {
      const res = await fetch(alert.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(5_000),
      });
      if (res.status >= 400) return `alert url responded ${res.status}`;
    }
    const cmd = alert.command;
    const bin = cmd?.[0];
    if (bin !== undefined && cmd !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(bin, cmd.slice(1), { stdio: ["pipe", "ignore", "pipe"] });
        const stderr: string[] = [];
        child.stderr?.on("data", (d: Buffer) => stderr.push(String(d)));
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`alert command exited ${code}: ${stderr.join("").slice(0, 200)}`))));
        child.stdin?.end(body);
      });
    }
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Scheduler loop for the daemon: every minute, run all due jobs (sequentially),
 * persist updated state + per-job execution history, fire the alert hook on
 * failures, and call the provided audit hook.
 */
export function startScheduler(
  file: string,
  hooks: {
    onResult: (job: KeepaliveJob, result: CheckResult) => void;
    historyFile?: string;
  },
): () => void {
  const timer = setInterval(() => {
    void (async () => {
      const config = loadConfig(file);
      let changed = false;
      const historyFile = hooks.historyFile ?? file.replace(/keepalive\.json$/, "keepalive-history.json");
      for (let i = 0; i < config.jobs.length; i++) {
        const job = config.jobs[i] as KeepaliveJob;
        if (!isDue(job)) continue;
        const { result, job: updated, durationMs } = await runJob(job);
        config.jobs[i] = updated;
        changed = true;
        hooks.onResult(updated, result);
        const entry: KeepaliveHistoryEntry = {
          ts: updated.lastRunAt ?? new Date().toISOString(),
          job: updated.name,
          status: updated.lastStatus ?? "error",
          loggedIn: result.loggedIn,
          durationMs,
          detail: result.failed.join(", "),
        };
        if (updated.lastStatus !== "ok" && config.alert !== undefined && shouldAlert(updated, config.alert)) {
          const alertErr = await sendAlert(config.alert, entry);
          entry.alert = alertErr === null ? "ok" : "error";
          if (alertErr !== null) entry.alertError = alertErr;
          if (alertErr === null) {
            // only a *delivered* alert starts the cooldown window
            config.jobs[i] = { ...updated, lastAlertAt: new Date().toISOString() };
            changed = true;
          }
        }
        saveHistory(appendHistory(loadHistory(historyFile), entry), historyFile);
      }
      if (changed) saveConfig(config, file);
    })();
  }, 60_000);
  return () => clearInterval(timer);
}

export type { ProxyResponse };
