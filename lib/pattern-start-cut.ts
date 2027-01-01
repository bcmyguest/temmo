// A pattern run whose entry step a runner restart cut. The run has done no work yet, so it starts again once, under the
// same id: the same worktree and the same sandbox name. What the cut start left is settled first, so no role gets a second
// session: a queued start is waited for, an opened session is kept, and one that never opened is cancelled and its record
// ended. Paused, off, or cut a second time, the run ends with a plain reason; `neverStarted` keeps it out of the day's ceiling.
import { setTimeout as delay } from "node:timers/promises";
import { factoryState } from "./factory-switch.ts";
import { readLastDeploy, restartNote } from "./land.ts";
import { addressOf, cutPatternEntry, failRun, launchPatternRun, runStatus, updateRun, withInstances, type RunReply } from "./pattern-runs.ts";
import { isProjectPaused } from "./project-pause.ts";
import { START_QUEUE } from "./start-queue.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- run files, workflow rows and session records are JSON
type Json = any;

/** The runner's effects a cut start needs. */
export type CutStartSeams = {
  env: NodeJS.ProcessEnv;
  now: () => number;
  log: (line: string) => void;
  durable: Json;
  sessions: Map<string, Json>;
  /** Settles once the runner's boot has recovered its sessions and swept its sandboxes. */
  booted: Promise<void>;
  releaseCancelled: (project: string, workflowId: string) => Promise<void>;
  /** Why a child run's parent can no longer take its result, or null. */
  endedParent: (project: string, run: Json) => string | null;
};

// How many of the newest session and queue workflows are searched for the run's own.
const RECENT = 200;
// How long a cancelled start may take to stop before the run gives up instead of starting a second session.
const STOP_MS = 30_000;

const NOT_COUNTED = "This one does not count toward today's limit.";

/** Why the run may not start now, with what the user can do, or "". */
function heldBecause(cfg: Json, run: Json, { env, now, endedParent }: CutStartSeams): string {
  const parent = endedParent(cfg.project, run);
  if (parent) return `It was not started again, because its ${parent}.`;
  let factory = run.pattern === "factory";
  if (run.parent?.run) try { factory = runStatus(cfg, run.parent.run).pattern === "factory"; } catch { /* endedParent answered */ }
  if (!factory) return isProjectPaused(cfg) ? "New work is paused for this project, so it was not started again. Resume new work, then start the run." : "";
  const { starts, state } = factoryState(cfg, env, now());
  if (starts) return "";
  if (state === "draining") return "The factory is paused, so it was not started again. Resume it to start a new run.";
  if (state === "off") return "The factory is off, so it was not started again. Turn it on to start a new run.";
  return "The factory is outside its hours, so it was not started again. A new run starts when the window opens.";
}

/** "Temmo updated while this run was starting": an update when a deploy caused this restart, else a restart. */
function cause(run: Json, { env, now }: CutStartSeams): string {
  let deployed = false;
  try { deployed = Boolean(restartNote(readLastDeploy(env), now())); } catch { /* an unreadable record names no deploy */ }
  return `Temmo ${deployed ? "updated" : "restarted"}${run.restartedAt ? " again" : ""} while this run was starting`;
}

/** Answers a cut entry step: the run goes on with the sessions it has, starts once more, or ends with a reason. */
export async function resumeCutStart({ cfg, runId, seed, launch, signal }: {
  cfg: Json; runId: string; seed: () => Json; launch: Json; signal: AbortSignal;
}, seams: CutStartSeams): Promise<{ reply: RunReply }> {
  const { env, now, log, durable, sessions, booted, releaseCancelled } = seams;
  let run: Json;
  try { run = runStatus(cfg, runId); } catch { run = seed(); } // cut before the run file was written
  const entry = run.definition.roles[0];
  const missing = (at: Json): number[] => at.live.filter(({ index }: Json) => !addressOf(at, entry.id, index)).map(({ index }: Json) => index);
  if (run.status !== "running" || !missing(run).length) return cutPatternEntry(cfg, runId);

  const stopped = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  stopped.catch(() => {});
  const orStop = <T>(work: Promise<T>): Promise<T> => Promise.race([work, stopped]);
  const rows = async (name: string): Promise<Json[]> => (await durable.listNamed(name, RECENT)).filter((row: Json) => row.status === "PENDING" && row.input?.patternRun === runId);
  // True once the workflow stopped and nothing it opened is live.
  const cancel = async (id: string): Promise<boolean> => {
    await durable.cancel(id);
    const ended = await orStop(Promise.race([
      Promise.resolve(durable.result(id)).then(() => true, () => true), delay(STOP_MS, false, { ref: false }),
    ]));
    await releaseCancelled(cfg.project, id);
    return ended;
  };

  let held = heldBecause(cfg, run, seams);
  let settled = true;
  if (held) {
    // Before the boot ends, so a recovered start does not go on to a turn. One whose harness took the brief is under way.
    for (const { id } of await rows(START_QUEUE)) await durable.cancel(id);
    for (const { id } of await rows("session")) {
      const sent = (await durable.steps(id)).some((step: Json) => step.name === "run.send" && step.status === "done");
      if (!sent) settled = await cancel(id) && settled;
    }
  }
  await orStop(booted);
  for (const { id } of await rows(START_QUEUE)) await orStop(Promise.resolve(durable.result(id)).catch(() => {}));
  const own = () => [...sessions.values()].filter(({ record, released }) => record.patternRun === runId && record.patternRole === entry.id && record.status !== "ended" && !released);
  for (const { id } of await rows("session")) {
    if (!own().some(({ record }) => record.workflowId === id)) settled = await cancel(id) && settled;
  }

  // The waits let the operator cancel the run or the reaper settle it.
  try { run = runStatus(cfg, runId); } catch { /* still unwritten */ }
  if (run.status !== "running") return cutPatternEntry(cfg, runId);
  const free = missing(run);
  const kept = own().map(({ record }) => record.address).filter((address) => !run.live.some(({ index }: Json) => addressOf(run, entry.id, index) === address));
  run = withInstances(run, kept.slice(0, free.length).map((session, at) => ({ role: entry.id, index: free[at], session })));
  const save = async (fields: Json) => {
    run = { ...run, ...fields };
    await updateRun(cfg, runId, (current) => ({ run: { ...current, ...fields, sessions: run.sessions, instances: run.instances } }), () => run);
  };
  if (!missing(run).length) {
    await save({});
    return cutPatternEntry(cfg, runId);
  }
  held ||= heldBecause(cfg, run, seams);
  const why = cause(run, seams);
  const next = run.pattern === "factory" ? "The next factory check starts a new run." : "Start it again to go on.";
  const reason = held ? `${why}. ${held}`
    : run.restartedAt ? `${why}, so it was not started a third time. ${next}`
    : settled ? "" : `${why}, and its first session did not stop in time, so it was not started again. ${next}`;
  if (reason) {
    const started = run.live.some(({ index }: Json) => addressOf(run, entry.id, index));
    await save(started ? {} : { neverStarted: true });
    const uncounted = !started && !run.parent && run.pattern === "factory";
    const failed = await failRun(cfg, runId, uncounted ? `${reason} ${NOT_COUNTED}` : reason);
    return { reply: { id: runId, status: failed.status, active: failed.active, detail: failed.error } };
  }
  log(`pattern ${runId}: ${why.replace(/^Temmo/, "temmo")}; starting it again`);
  await save({ restartedAt: now(), notes: [...(run.notes ?? []), `${why}. It was started again.`] });
  return { reply: await launchPatternRun(cfg, run, env, launch) };
}
