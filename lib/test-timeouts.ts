// How npm test (scripts/run-tests.mjs) fits a loaded host. It sets TEMMO_TEST_TIMEOUT_SCALE; outside the test runner the
// variable is unset and every timeout keeps its default.
import { cpus as cpuTimes } from "node:os";

export const TEST_TIMEOUT_SCALE = "3";
const CPU_SAMPLE_MS = 1000;

/** ms times TEMMO_TEST_TIMEOUT_SCALE; a missing, zero, negative or non-numeric factor leaves ms unchanged. */
export function scaleTimeout(ms: number, env: NodeJS.ProcessEnv = process.env): number {
  const factor = Number(env.TEMMO_TEST_TIMEOUT_SCALE);
  return Number.isFinite(factor) && factor > 0 ? Math.round(ms * factor) : ms;
}

/**
 * Cores busy computing over sampleMs. The load average also counts processes waiting on a disk, and this suite writes a
 * lot: it held runs back, or cut them to 2 files at once, on a host whose cores were idle. Containers read the host's cores.
 */
export async function busyCores({ sampleMs = CPU_SAMPLE_MS, times = () => cpuTimes().map((c) => c.times), now = () => performance.now(), sleep }: { sampleMs?: number; times?: () => Array<{ user: number; nice: number; sys: number; irq: number }>; now?: () => number; sleep: (ms: number) => Promise<void> }): Promise<number> {
  const computed = () => times().reduce((sum, t) => sum + t.user + t.nice + t.sys + t.irq, 0);
  const [before, started] = [computed(), now()];
  await sleep(sampleMs);
  return (computed() - before) / Math.max(1, now() - started);
}

/**
 * How many test files npm test runs at once: half the cores (each file starts runners, git and fake sessions), capped
 * at the cores the host leaves free (busyCores), at least 2 and at most cpus. Waits written in test files
 * are not scaled, so they need free cores rather than longer timeouts. TEMMO_TEST_CONCURRENCY, a positive integer,
 * overrides the count.
 */
export function testConcurrency({ cpus, busy, env = process.env }: { cpus: number; busy: number; env?: NodeJS.ProcessEnv }): number {
  const fixed = env.TEMMO_TEST_CONCURRENCY;
  if (fixed && /^[1-9]\d*$/.test(fixed)) return Number(fixed);
  return Math.min(cpus, Math.max(2, Math.floor(Math.min(cpus / 2, cpus - busy))));
}

/** The busy cores at or under which npm test starts: three quarters of them. */
export function startBusy(cpus: number): number {
  return Math.max(1, cpus * 0.75);
}

/**
 * Waits until the host's busy cores fall to startBusy(cpus), checking every pollMs, for at most maxWaitMs; returns the
 * ms waited. Test files assert wall-clock bounds, so a run on a saturated host fails them whatever its own concurrency.
 */
export async function waitForCores({ cpus, busy, maxWaitMs, pollMs = 15_000, now = Date.now, sleep }: { cpus: number; busy: () => number | Promise<number>; maxWaitMs: number; pollMs?: number; now?: () => number; sleep: (ms: number) => Promise<void> }): Promise<number> {
  const started = now();
  while (await busy() > startBusy(cpus) && now() - started < maxWaitMs) await sleep(Math.min(pollMs, maxWaitMs - (now() - started)));
  return now() - started;
}

/** args without any --test-concurrency, which npm test sets from the host's load. */
export function withoutConcurrency(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--test-concurrency") { i++; continue; }
    if (args[i].startsWith("--test-concurrency=")) continue;
    out.push(args[i]);
  }
  return out;
}
