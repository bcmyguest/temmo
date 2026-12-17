// How npm test (scripts/run-tests.mjs) fits a loaded host. It sets TEMMO_TEST_TIMEOUT_SCALE; outside the test runner the
// variable is unset and every timeout keeps its default.
export const TEST_TIMEOUT_SCALE = "3";

/** ms times TEMMO_TEST_TIMEOUT_SCALE; a missing, zero, negative or non-numeric factor leaves ms unchanged. */
export function scaleTimeout(ms: number, env: NodeJS.ProcessEnv = process.env): number {
  const factor = Number(env.TEMMO_TEST_TIMEOUT_SCALE);
  return Number.isFinite(factor) && factor > 0 ? Math.round(ms * factor) : ms;
}

/**
 * How many test files npm test runs at once: a quarter of the cores (each file starts runners, git and fake sessions),
 * capped at the cores the 1-minute load average leaves free, at least 2 and at most cpus. Waits written in test files
 * are not scaled, so they need free cores rather than longer timeouts. TEMMO_TEST_CONCURRENCY, a positive integer,
 * overrides the count.
 */
export function testConcurrency({ cpus, load, env = process.env }: { cpus: number; load: number; env?: NodeJS.ProcessEnv }): number {
  const fixed = env.TEMMO_TEST_CONCURRENCY;
  if (fixed && /^[1-9]\d*$/.test(fixed)) return Number(fixed);
  return Math.min(cpus, Math.max(2, Math.floor(Math.min(cpus / 4, cpus - load))));
}

/** The 1-minute load at or under which npm test starts: three quarters of the cores. */
export function startLoad(cpus: number): number {
  return Math.max(1, cpus * 0.75);
}

/**
 * Waits until the host's 1-minute load falls to startLoad(cpus), checking every pollMs, for at most maxWaitMs; returns the
 * ms waited. Test files assert wall-clock bounds, so a run on a saturated host fails them whatever its own concurrency.
 * Containers share the host's load average, so test runs in sandboxes and on the host back off on the same reading.
 */
export async function waitForCores({ cpus, load, maxWaitMs, pollMs = 15_000, now = Date.now, sleep }: { cpus: number; load: () => number; maxWaitMs: number; pollMs?: number; now?: () => number; sleep: (ms: number) => Promise<void> }): Promise<number> {
  const started = now();
  while (load() > startLoad(cpus) && now() - started < maxWaitMs) await sleep(Math.min(pollMs, maxWaitMs - (now() - started)));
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
