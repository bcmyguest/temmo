// The restart check after `temmo deploy`: temmo-bus and temmo-runner must answer their health routes within a deadline.
// It runs in the transient unit that restarts them (`deploy --settle`), so it outlives the runner's restart.
import { DEFAULT_URL, loadConfig } from "./config.ts";
import { runnerRequest, runnerSocket } from "./runner-request.ts";

export const SETTLE_DEADLINE_MS = 2 * 60_000;
export const SETTLE_POLL_MS = 2000;
const PROBE_TIMEOUT_MS = 3000;

/** A role's health: null when it answers, else the reason it does not. */
export type Probe = (role: "bus" | "runner") => Promise<string | null>;

/** Asks the bus (GET /health) or the runner (GET /v1/health on its control socket) whether it is up. */
export async function probeService(env: NodeJS.ProcessEnv, role: "bus" | "runner"): Promise<string | null> {
  try {
    if (role === "bus") {
      const cfg = loadConfig(env);
      const url = "url" in cfg ? cfg.url : DEFAULT_URL;
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      return res.ok ? null : `temmo-bus answered ${res.status} on /health`;
    }
    const res = await runnerRequest("GET", "/v1/health", undefined, { socket: runnerSocket(env), timeoutMs: PROBE_TIMEOUT_MS });
    return res.status === 200 && res.body?.ok === true ? null : `temmo-runner answered ${res.status} on /v1/health`;
  } catch (error) {
    return `temmo-${role} did not answer its health check: ${(error as Error).message}`;
  }
}

/** The first failing check once the deadline passes, or null as soon as both roles answer. */
export async function waitHealthy({ probe, now, wait, deadlineMs = SETTLE_DEADLINE_MS }: {
  probe: Probe; now: () => number; wait: (ms: number) => Promise<void>; deadlineMs?: number;
}): Promise<string | null> {
  const until = now() + deadlineMs;
  for (;;) {
    let reason: string | null = null;
    for (const role of ["bus", "runner"] as const) {
      reason = await probe(role);
      if (reason) break;
    }
    if (!reason) return null;
    if (now() >= until) return reason;
    await wait(SETTLE_POLL_MS);
  }
}
