// Factory stall watchdog: wakes an idle owner of a stalled building/review task once, then tells the PM once per episode.
// A pattern role session it wakes or tells gets its role brief re-sent first, so a session that lost its conversation regains its role.
// It also wakes an idle factory lane that owns no building task while decided, ready, unowned tasks wait.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./store.ts";
import { enteredAt } from "./pattern-stall.ts";
import { openQuestions } from "./questions.ts";
import { sortTasks } from "./task-order.ts";
import { needsDecision } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- tasks and owned records are JSON read from disk
type Json = any;
type Episode = { progressAt: number; wokeAt?: number; pmAt?: number; revivedAt?: number };

export const STALL_MINUTES = 45;
export const STALL_BY = "factory-stall";
const STALLABLE = ["building", "review"];

/** The episode file, next to the project's factory switch marker. */
export const stallFile = (cfg: { stateDir: string; project: string }) => join(cfg.stateDir, cfg.project, "factory-stalls.json");

/** The last time each idle lane was woken, beside the stall episodes. */
export const idleLaneFile = (cfg: { stateDir: string; project: string }) => join(cfg.stateDir, cfg.project, "factory-idle-lanes.json");

function readEpisodes(file: string): Record<string, Episode> {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
}

/**
 * One line per action; `owned` are owned session records, and new task progress ends a stall episode. `rebrief` re-sends
 * a pattern role session its brief and resolves a log line, or "" for a session that holds no role; it runs before the
 * episode's one wake or one PM notice, so at most once per address per episode.
 */
export async function checkStalls({ cfg, tasks, owned, pms, notify, rebrief, thresholdMs, now = Date.now() }: {
  cfg: { stateDir: string; project: string }; tasks: Json; owned: Json[]; pms: string[];
  notify: (address: string, text: string) => Promise<void>; rebrief?: (address: string) => Promise<string>; thresholdMs: number; now?: number;
}): Promise<string[]> {
  const file = stallFile(cfg);
  const before = readEpisodes(file);
  const episodes: Record<string, Episode> = {};
  const records = new Map(owned.map((record) => [record.address, record]));
  const out: string[] = [];
  const escalate: { task: Json; text: string }[] = [];
  const rebriefed = new Set<string>();
  const regain = async (address: string) => {
    if (!rebrief || rebriefed.has(address)) return;
    rebriefed.add(address);
    try {
      const line = await rebrief(address);
      if (line) out.push(`stall: ${line}`);
    } catch (error) { out.push(`stall: could not rebrief ${address}: ${(error as Error).message}`); }
  };
  for (const task of tasks.list()) {
    if (!STALLABLE.includes(task.status) || typeof task.owner !== "string" || !task.owner) continue;
    // The watchdog's own lines are not progress, so a wake never resets its episode.
    const progressAt = Math.max(task.created ?? 0, ...(task.progress ?? []).filter((item: Json) => item.by !== STALL_BY).map((item: Json) => item.at ?? 0));
    const prior = before[task.id]?.progressAt === progressAt ? before[task.id] : undefined;
    if (prior) episodes[task.id] = prior;
    const record = records.get(task.owner);
    // An owner whose process exited (a crash or runner restart) is rebriefed back up at once, once per episode, to continue.
    if (record && record.status !== "ended" && record.down && rebrief && !prior?.revivedAt) {
      const episode = episodes[task.id] = prior ?? { progressAt };
      episode.revivedAt = now;
      try {
        const line = await rebrief(task.owner);
        rebriefed.add(task.owner);
        if (line) out.push(`stall: ${line}`);
        await notify(task.owner, `Your process exited while task ${task.id} ("${task.title}") was ${task.status} under you. Continue it from your pad, the task's progress and your worktree.`);
        await tasks.update(task.id, { progress: { by: STALL_BY, text: `stall: revived ${task.owner} after its process exited` } });
        out.push(`stall: revived ${task.owner} for ${task.id}`);
        continue;
      } catch (error) { out.push(`stall: could not revive ${task.owner} for ${task.id}: ${(error as Error).message}`); }
    }
    const gone = !record || record.status === "ended" || Boolean(record.down);
    if (!gone && (record.status !== "idle" || record.run)) continue;
    const idleMs = now - Math.max(progressAt, gone ? 0 : record.lastTurnAt ?? record.updatedAt ?? 0);
    if (idleMs < thresholdMs) continue;
    const episode = episodes[task.id] = prior ?? { progressAt };
    const minutes = Math.round(idleMs / 60_000);
    if (!gone && episode.wokeAt === undefined) {
      const text = `Task ${task.id} ("${task.title}") is ${task.status} under you, but it has had no progress and you no turn for ${minutes} min. Continue it from your pad and the task's progress, or record on the task what blocks it.`;
      await regain(task.owner);
      try { await notify(task.owner, text); } catch (error) { out.push(`stall: could not wake ${task.owner} for ${task.id}: ${(error as Error).message}`); continue; }
      episode.wokeAt = now;
      await tasks.update(task.id, { progress: { by: STALL_BY, text: `stall: woke ${task.owner} after ${minutes} min idle` } });
      out.push(`stall: woke ${task.owner} for ${task.id} after ${minutes} min idle`);
    } else if (episode.pmAt === undefined && (gone || now - (episode.wokeAt ?? now) >= thresholdMs)) {
      escalate.push({ task, text: `${task.id} (${task.status}, ${task.owner} ${gone ? "is gone" : "was woken and stayed idle"}, ${Math.round((now - progressAt) / 60_000)} min without progress)` });
    }
  }
  if (escalate.length) {
    const ids = escalate.map(({ task }) => task.id).join(", ");
    const text = `Stalled tasks, owner idle and no progress for at least ${Math.round(thresholdMs / 60_000)} min: ${escalate.map((item) => item.text).join("; ")}. Decide each: reassign, release or block it.`;
    let told = false;
    for (const pm of pms) {
      await regain(pm);
      try { await notify(pm, text); told = true; out.push(`stall: told PM ${pm} about ${ids}`); } catch (error) { out.push(`stall: could not tell PM ${pm} about ${ids}: ${(error as Error).message}`); }
    }
    if (!pms.length) out.push(`stall: no factory PM to tell about ${ids}`);
    if (told) for (const { task } of escalate) episodes[task.id].pmAt = now;
  }
  writeFileAtomic(file, `${JSON.stringify(episodes)}\n`);
  return out;
}

/**
 * Wakes each idle lane of a running factory run while a decided task that no lane owns has every blocker done: a lane
 * whose owned record is idle with no queued run and that owns no building task, including one whose process exited, which
 * the rebrief starts again. An ended lane is left to the PM. Each lane
 * is rebriefed, then told, at most once per threshold. `claimable` drops tasks the open PR cap holds. With no such task,
 * a lane still live from a hold that ended (`capEnd`) is told once to send round over, since it was told to wait for the tick. Returns one line per action.
 */
export async function wakeIdleLanes({ cfg, tasks, owned, runs, notify, rebrief, thresholdMs, claimable = () => true, capEnd, now = Date.now() }: {
  cfg: { stateDir: string; project: string }; tasks: Json; owned: Json[]; runs: Json[];
  notify: (address: string, text: string) => Promise<void>; rebrief?: (address: string) => Promise<string>; thresholdMs: number; claimable?: (task: Json) => boolean; capEnd?: number; now?: number;
}): Promise<string[]> {
  const list: Json[] = tasks.list();
  const byId = new Map(list.map((task) => [task.id, task]));
  const ready = sortTasks(list.filter((task) => task.status === "decided" && !task.owner && claimable(task)
    && (task.blockers ?? []).every((id: string) => byId.get(id)?.status === "done")));
  const freed = !ready.length && capEnd !== undefined && capEnd < now ? capEnd : undefined;
  if (!ready.length && freed === undefined) return [];
  const building = new Set(list.filter((task) => task.status === "building" && task.owner).map((task) => task.owner));
  // A lane that became live before the hold ended and has not handed off since, unless it waits on the operator.
  const stranded = (run: Json, index: number, address: string, record: Json, end: number) =>
    (run.live ?? []).some((token: Json) => token.role === "lane" && token.index === index)
    && enteredAt(run, "lane", index) < end && (woken[address] ?? 0) < end
    && !record.approvals?.length && !list.some((task) => needsDecision(task) && task.question?.by === address)
    && !openQuestions({ ...cfg, peer: address.split("#")[0], session: address.split("#")[1] } as Json).length;
  const records = new Map(owned.map((record) => [record.address, record]));
  const file = idleLaneFile(cfg);
  const woken: Record<string, number> = readEpisodes(file) as Json;
  const ids = ready.slice(0, 5).map((task) => task.id).join(", ");
  const text = ready.length
    ? `${ready.length} decided task(s) wait with no lane: ${ids}. Claim the first in priority order that no lane owns (task_update owner=you status=building) and build it.`
    : "The open PR cap no longer holds. Claim a decided task whose blockers are done or have an open PR; if there is none, send round over.";
  const out: string[] = [];
  let changed = false;
  for (const run of runs) {
    if (run.definition?.name !== "factory" || run.status !== "running") continue;
    for (const [index, address] of (run.instances?.lane ?? []).entries()) {
      const record = records.get(address);
      if (typeof address !== "string" || !record || record.status !== "idle" || record.run || building.has(address)) continue;
      if (freed !== undefined && !stranded(run, index, address, record, freed)) continue;
      // A lane whose process exited (a runner restart) comes back only through a rebrief; without one it stays down.
      if (record.down && !rebrief) continue;
      if (typeof woken[address] === "number" && now - woken[address] < thresholdMs) continue;
      if (rebrief) {
        try {
          const line = await rebrief(address);
          if (line) out.push(`stall: ${line}`);
        } catch (error) { out.push(`stall: could not rebrief ${address}: ${(error as Error).message}`); }
      }
      try { await notify(address, text); } catch (error) { out.push(`stall: could not wake idle lane ${address} (run ${run.id}): ${(error as Error).message}`); continue; }
      woken[address] = now;
      changed = true;
      out.push(`stall: woke idle lane ${address} (run ${run.id}): ${ready.length ? `${ready.length} decided task(s) wait` : "the open PR cap ended"}`);
    }
  }
  if (changed) writeFileAtomic(file, `${JSON.stringify(woken)}\n`);
  return out;
}
