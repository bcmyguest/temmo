// Wall-clock caps in tests, stretched by the factor npm test sets for a loaded host (lib/test-timeouts.ts).
import { scaleTimeout } from "../../lib/test-timeouts.ts";

/** ms times TEMMO_TEST_TIMEOUT_SCALE; unchanged when a file runs outside npm test. */
export const scaled = (ms) => scaleTimeout(ms);
