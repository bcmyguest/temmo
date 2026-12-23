// Reads each account's plan usage while someone looks at Home, so a bar moves without a session of the runner's.
// Each read is a control request: it sends no prompt and costs no usage (docs/phone-ui.md, "Plan usage").
import type { AccountUsageReport } from "../lib/account-usage.ts";
import type { Adapter, SessionHandle } from "./types.d.ts";

/** The time between two reads of one account. The Claude CLI serves a cached answer for up to a minute. */
export const USAGE_POLL_MS = 2 * 60_000;
export const USAGE_PAUSE_MAX_MS = 30 * 60_000;

type Reading = { at: number; pause: number; failures: number };
type UsagePollOptions = {
  adapters: ReadonlyMap<string, Adapter>;
  env: Record<string, string>;
  /** An idle open session of the harness, whose process can answer without a new one. */
  idle: (harness: string) => SessionHandle | undefined;
  record: (report: AccountUsageReport) => void;
  log: (line: string) => void;
  now: () => number;
};

/** refresh() reads every account that is due, one at a time, and resolves true when it recorded one. Calls during a pass share it. */
export function createUsagePoll({ adapters, env, idle, record, log, now }: UsagePollOptions) {
  const readings = new Map<string, Reading>();
  let pass: Promise<boolean> | null = null;

  async function read(adapter: Adapter): Promise<boolean> {
    const last = readings.get(adapter.harness);
    const at = now();
    if (last && at - last.at < last.pause) return false;
    const failures = last?.failures ?? 0;
    try {
      // After a failure a new process answers, so one bad session cannot stop the reads.
      const session = failures ? undefined : idle(adapter.harness);
      const report = await (session?.accountUsage ? session.accountUsage() : adapter.accountUsage?.(env)) ?? null;
      if (report) record(report);
      // No plan limit applies to an API key, so asking again soon is pointless.
      readings.set(adapter.harness, { at, pause: report ? USAGE_POLL_MS : USAGE_PAUSE_MAX_MS, failures: 0 });
      return report !== null;
    } catch (error) {
      if (!failures) log(`${adapter.harness}: account usage read failed: ${(error as Error).message}`);
      readings.set(adapter.harness, { at, pause: Math.min(USAGE_POLL_MS * 2 ** (failures + 1), USAGE_PAUSE_MAX_MS), failures: failures + 1 });
      return false;
    }
  }

  async function readAll(): Promise<boolean> {
    let recorded = false;
    for (const adapter of adapters.values()) if (adapter.accountUsage) recorded = await read(adapter) || recorded;
    return recorded;
  }

  return {
    refresh(): Promise<boolean> {
      pass ??= readAll().finally(() => { pass = null; });
      return pass;
    },
  };
}
