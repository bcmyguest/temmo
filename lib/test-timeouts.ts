// Timeouts the tests hit when the host is loaded. npm test sets TEMMO_TEST_TIMEOUT_SCALE (scripts/run-tests.mjs); outside
// the test runner the variable is unset and every timeout keeps its default.
export const TEST_TIMEOUT_SCALE = "3";

/** ms times TEMMO_TEST_TIMEOUT_SCALE; a missing, zero, negative or non-numeric factor leaves ms unchanged. */
export function scaleTimeout(ms: number, env: NodeJS.ProcessEnv = process.env): number {
  const factor = Number(env.TEMMO_TEST_TIMEOUT_SCALE);
  return Number.isFinite(factor) && factor > 0 ? Math.round(ms * factor) : ms;
}
