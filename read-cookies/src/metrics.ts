/**
 * In-process metrics for the daemon: counters, latency statistics and a
 * Prometheus-style text rendering. Everything is derived from request handling
 * in server.ts — no secrets ever enter a label or value (hosts are NOT
 * recorded here; only status classes and outcome categories).
 *
 * Design notes:
 * - Counters are plain number records in a Map; label combinations are
 *   pre-canonicalized by the caller (name + sorted label values).
 * - Latency: a fixed-size ring of recent durations (ms) plus aggregate
 *   count/sum/max; percentiles are computed on the ring (approximation —
 *   good enough for a dashboard, bounded memory).
 */

export type CounterName =
  | "requests_total"
  | "requests_ok_total"
  | "requests_upstream_error_total"
  | "policy_denied_total"
  | "auth_failed_total"
  | "rate_limited_total"
  | "budget_exhausted_total"
  | "busy_total"
  | "redactions_total"
  | "cookies_injected_total"
  | "set_cookies_dropped_total"
  | "scrub_disabled_total";

export interface MetricLabels {
  /** "2xx" | "4xx" | "5xx" for request outcomes */
  statusClass?: string;
  /** HTTP verb, uppercased */
  method?: string;
  /** endpoint path (e.g. "/v1/request") — no query, no host */
  route?: string;
}

const LATENCY_RING_SIZE = 1024;

export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly latencyRing: number[] = [];
  private latencyIndex = 0;
  private latencyCount = 0;
  latencySumMs = 0;
  latencyMaxMs = 0;
  private readonly startedAt = Date.now();

  inc(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  /** Record one proxied-request duration in milliseconds. */
  observeLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.latencyRing.length < LATENCY_RING_SIZE) {
      this.latencyRing.push(ms);
    } else {
      this.latencyRing[this.latencyIndex] = ms;
      this.latencyIndex = (this.latencyIndex + 1) % LATENCY_RING_SIZE;
    }
    this.latencyCount += 1;
    this.latencySumMs += ms;
    if (ms > this.latencyMaxMs) this.latencyMaxMs = ms;
  }

  get(name: CounterName): number {
    return this.counters.get(name) ?? 0;
  }

  get uptimeSec(): number {
    return Math.floor((Date.now() - this.startedAt) / 1000);
  }

  get inFlight(): number {
    return this._inFlight;
  }

  set inFlight(v: number) {
    this._inFlight = v;
  }

  private _inFlight = 0;

  /** Latency stats over the recent ring. */
  latency(): { count: number; avgMs: number; p50Ms: number; p95Ms: number; maxMs: number } {
    const sample = [...this.latencyRing].sort((a, b) => a - b);
    const pick = (q: number): number => {
      if (sample.length === 0) return 0;
      const idx = Math.min(sample.length - 1, Math.floor(q * sample.length));
      return Math.round(sample[idx] ?? 0);
    };
    return {
      count: this.latencyCount,
      avgMs: this.latencyCount > 0 ? Math.round(this.latencySumMs / this.latencyCount) : 0,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      maxMs: Math.round(this.latencyMaxMs),
    };
  }

  /** Machine-readable snapshot (no secrets). */
  snapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {
      uptimeSec: this.uptimeSec,
      inFlight: this.inFlight,
      latency: this.latency(),
    };
    for (const [name, value] of this.counters) out[name] = value;
    return out;
  }

  /**
   * Prometheus text exposition format (types omitted — the metric names are
   * the contract; every value is a counter or gauge in base units).
   */
  renderPrometheus(): string {
    const lines: string[] = [];
    const emit = (name: string, value: number): void => { lines.push(`read_cookies_${name} ${value}`); };
    emit("uptime_seconds", this.uptimeSec);
    emit("in_flight_requests", this.inFlight);
    const lat = this.latency();
    emit("request_duration_ms_count", lat.count);
    emit("request_duration_ms_avg", lat.avgMs);
    emit("request_duration_ms_p50", lat.p50Ms);
    emit("request_duration_ms_p95", lat.p95Ms);
    emit("request_duration_ms_max", lat.maxMs);
    for (const [name, value] of [...this.counters.entries()].sort()) emit(name, value);
    return lines.join("\n") + "\n";
  }
}
