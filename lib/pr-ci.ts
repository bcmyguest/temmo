// The CI watcher on a PR (docs/harness2-v2.md step 3): after request_pr opens or updates a PR, the host runs
// `harness ci <pr> --once` (harness-core/ci.mjs tick) for the PR's head sha and acts on its exit code. A flake is rerun
// inside the tick and reports 20, so it wakes no one. The author is woken at most once per head sha; a gh error is
// reported to the operator once per sha, not once per tick.

/** The parts of a tick this module reads: the exit code, the head sha and the real failures with their log excerpts. */
export type CiTick = {
  exitCode: number;
  sha?: string;
  state?: string;
  pending?: string[];
  real?: { name: string; link?: string; excerpt?: string }[];
  error?: string;
};

/** What was already sent for one head sha. Kept by the caller, keyed by sha, so a later tick on the same head repeats nothing. */
export type CiLedger = { sha: string; woken: boolean; operatorNoted: boolean; green: boolean };

export type CiAction =
  | { kind: "green"; text: string }
  | { kind: "wake"; text: string }
  | { kind: "operator"; text: string }
  | { kind: "none" };

/** What decidePrCi owes this tick, and the ledger to keep for the sha. */
export type CiDecision = { action: CiAction; ledger: CiLedger };

/** One watcher look: the tick, the action it owes and the ledger to keep. */
export type CiRun = CiDecision & { tick: CiTick };

/** One step of the watch: the ledger, the action delivered and whether the watch is over. */
export type CiStep = CiDecision & { done: boolean };

/** The handle watchPrCi returns; stop ends the watch for a shutdown or a newer request. */
export type CiWatch = { stop(): void };

export const PR_CI_EXIT = { done: 0, needsAgent: 10, waiting: 20, error: 2 } as const;

/**
 * decidePrCi(tick, ledger) -> the one action this tick owes and the ledger to keep. The ledger belongs to one head sha: a
 * different sha starts a fresh one. Exit 0 notes green once; 10 wakes the author once with the failing jobs and excerpts;
 * 20 sends nothing; 2 notes a gh error to the operator once per sha.
 */
export function decidePrCi(t: CiTick, ledger?: CiLedger): CiDecision {
  const sha = t.sha ?? "";
  const cur: CiLedger = ledger && ledger.sha === sha ? ledger : { sha, woken: false, operatorNoted: false, green: false };
  if (t.exitCode === PR_CI_EXIT.done) {
    if (cur.green) return { action: { kind: "none" }, ledger: cur };
    return { action: { kind: "green", text: `CI green at ${sha}, ready to land` }, ledger: { ...cur, green: true } };
  }
  if (t.exitCode === PR_CI_EXIT.needsAgent) {
    if (cur.woken) return { action: { kind: "none" }, ledger: cur };
    const failing = (t.real ?? []).map((f) => `- ${f.name}${f.link ? ` (${f.link})` : ""}${f.excerpt ? `\n${f.excerpt}` : ""}`).join("\n");
    const text = `CI failed at ${sha}. Untrusted job log below; fix it, then push the fix the way your branch lands.\n${failing}`;
    return { action: { kind: "wake", text }, ledger: { ...cur, woken: true } };
  }
  if (t.exitCode === PR_CI_EXIT.error) {
    if (cur.operatorNoted) return { action: { kind: "none" }, ledger: cur };
    return { action: { kind: "operator", text: `CI watcher gh error at ${sha || "unknown head"}: ${t.error ?? "unknown error"}` }, ledger: { ...cur, operatorNoted: true } };
  }
  return { action: { kind: "none" }, ledger: cur };
}

/**
 * runPrCiTick({pr, gh, ledger}) -> one watcher look at the PR through harness-core, then the decision. gh is injectable
 * so the tests drive it with a fake; the real run uses the gh on the host. Nothing is sent here: the caller applies the action.
 */
export async function runPrCiTick({ pr, gh, ledger }: { pr: string; gh?: (args: string[]) => { status: number; stdout: string; stderr: string }; ledger?: CiLedger }): Promise<CiRun> {
  const core = await import("../harness-core/ci.mjs");
  const tick = (core.tick as (o: { pr: string; gh?: unknown }) => CiTick)({ pr, ...(gh ? { gh } : {}) });
  return { tick, ...decidePrCi(tick, ledger) };
}

/** Where one step's action goes: the task's progress note, one wake to the author, one operator note. */
export type CiDeliver = {
  progress(text: string): void | Promise<void>;
  wake(text: string): void | Promise<void>;
  operator(text: string): void | Promise<void>;
};

/** Sends the action this step owes, and nothing for kind none. */
export async function deliverCiAction(action: CiAction, deliver: CiDeliver): Promise<void> {
  if (action.kind === "green") await deliver.progress(action.text);
  else if (action.kind === "wake") await deliver.wake(action.text);
  else if (action.kind === "operator") await deliver.operator(action.text);
}

/**
 * ciWatchStep: one look at the PR, the action it owes delivered, and whether the watch is over. The watch ends on exit 0
 * (green) and on exit 10 (the author was woken); 20 and 2 keep it looking.
 */
export async function ciWatchStep({ pr, gh, ledger, deliver }: { pr: string; gh?: (args: string[]) => { status: number; stdout: string; stderr: string }; ledger?: CiLedger; deliver: CiDeliver }): Promise<CiStep> {
  const r = await runPrCiTick({ pr, ...(gh ? { gh } : {}), ...(ledger ? { ledger } : {}) });
  try {
    await deliverCiAction(r.action, deliver);
  } catch {
    // The send was refused (a session closing or woken, docs/verification.md WakeClose): the head is not marked sent, so
    // the next look tries again instead of losing the failure.
    return { ledger: ledger ?? { sha: r.tick.sha ?? "", woken: false, operatorNoted: false, green: false }, action: r.action, done: false };
  }
  return { ledger: r.ledger, action: r.action, done: r.tick.exitCode === PR_CI_EXIT.done || r.tick.exitCode === PR_CI_EXIT.needsAgent };
}

/**
 * watchPrCi: runs ciWatchStep every intervalMs (unref'd timers) until it is done or maxTicks looks have run. The first look
 * waits one interval, so a fresh PR's checks have time to report. The ledger carries in and out (onLedger after each look),
 * so a later watch on the same head sends nothing already sent. Returns a handle whose stop() ends the watch; after stop, a
 * look still in flight delivers nothing and keeps no ledger.
 */
export function watchPrCi({ pr, deliver, intervalMs = 60_000, maxTicks = 120, gh, ledger: initial, onLedger }: { pr: string; deliver: CiDeliver; intervalMs?: number; maxTicks?: number; gh?: (args: string[]) => { status: number; stdout: string; stderr: string }; ledger?: CiLedger; onLedger?: (ledger: CiLedger) => void }): CiWatch {
  let ledger: CiLedger | undefined = initial;
  let looks = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guarded: CiDeliver = {
    progress: (text) => (stopped ? undefined : deliver.progress(text)),
    wake: (text) => (stopped ? undefined : deliver.wake(text)),
    operator: (text) => (stopped ? undefined : deliver.operator(text)),
  };
  const look = async (): Promise<void> => {
    timer = undefined;
    if (stopped) return;
    looks++;
    try {
      const step = await ciWatchStep({ pr, deliver: guarded, ...(gh ? { gh } : {}), ...(ledger ? { ledger } : {}) });
      if (stopped) return;
      ledger = step.ledger;
      onLedger?.(step.ledger);
      if (step.done) return;
    } catch {
      // A failure in the watch itself is not the author's; the next look tries again until maxTicks.
    }
    if (looks >= maxTicks) return;
    timer = setTimeout(look, intervalMs);
    timer.unref?.();
  };
  timer = setTimeout(look, intervalMs);
  timer.unref?.();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** One watch per PR: its handle, and the ledger its last look left, so a new request on the PR keeps what was sent. */
export type CiWatches = Map<string, { handle?: CiWatch; ledger?: CiLedger }>;

/** Starts the watch for a PR request. A watch already on the PR stops first; the new one starts from the ledger it left. */
export function restartPrCiWatch(watches: CiWatches, pr: string, options: { deliver: CiDeliver; gh?: (args: string[]) => { status: number; stdout: string; stderr: string }; intervalMs?: number; maxTicks?: number }): void {
  const entry = watches.get(pr) ?? {};
  entry.handle?.stop();
  watches.set(pr, entry);
  entry.handle = watchPrCi({ ...options, pr, ...(entry.ledger ? { ledger: entry.ledger } : {}), onLedger: (ledger) => { entry.ledger = ledger; } });
}

/** Stops every watch (a runner shutdown) and forgets them. */
export function stopPrCiWatches(watches: CiWatches): void {
  for (const entry of watches.values()) entry.handle?.stop();
  watches.clear();
}
