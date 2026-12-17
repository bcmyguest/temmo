// Timeouts the tests hit when the host is loaded. npm test sets TEMMO_TEST_TIMEOUT_SCALE (scripts/run-tests.mjs); outside
// the test runner the variable is unset and every timeout keeps its default.
export const TEST_TIMEOUT_SCALE = "3";

/** ms times TEMMO_TEST_TIMEOUT_SCALE; a missing, zero, negative or non-numeric factor leaves ms unchanged. */
export function scaleTimeout(ms: number, env: NodeJS.ProcessEnv = process.env): number {
  const factor = Number(env.TEMMO_TEST_TIMEOUT_SCALE);
  return Number.isFinite(factor) && factor > 0 ? Math.round(ms * factor) : ms;
}

/**
 * How many test files npm test runs at once: a quarter of the cores (each file starts runners, git and fake sessions), less the load the host already carries (other lanes'
 * builds), at least 2 and at most cpus. Many tests wait on wall-clock deadlines in the test file itself, which the
 * timeout scale cannot reach, so they need free cores rather than longer waits. TEMMO_TEST_CONCURRENCY, a positive
 * integer, overrides the count.
 */
export function testConcurrency({ cpus, load, env = process.env }: { cpus: number; load: number; env?: NodeJS.ProcessEnv }): number {
  const fixed = env.TEMMO_TEST_CONCURRENCY;
  if (fixed && /^[1-9]\d*$/.test(fixed)) return Number(fixed);
  return Math.min(cpus, Math.max(2, Math.floor(Math.min(cpus / 4, cpus - load))));
}
