// Factory stall watchdog: wakes an idle owner of a stalled building/review task once, then tells the PM once per episode.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- tasks and owned records are JSON read from disk
type Json = any;
type Episode = { progressAt: number; wokeAt?: number; pmAt?: number };

export const STALL_MINUTES = 45;
export const STALL_BY = "factory-stall";
const STALLABLE = ["building", "review"];

/** The episode file, next to the project's factory switch marker. */
export const stallFile = (cfg: { stateDir: string; project: string }) => join(cfg.stateDir, cfg.project, "factory-stalls.json");

function readEpisodes(file: string): Record<string, Episode> {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
}

/** One line per action; `owned` are owned session records, and new task progress ends a stall episode. */
export async function checkStalls({ cfg, tasks, owned, pms, notify, thresholdMs, now = Date.now() }: {
  cfg: { stateDir: string; project: string }; tasks: Json; owned: Json[]; pms: string[];
  notify: (address: string, text: string) => Promise<void>; thresholdMs: number; now?: number;
}): Promise<string[]> {
  const file = stallFile(cfg);
  const before = readEpisodes(file);
  const episodes: Record<string, Episode> = {};
  const records = new Map(owned.map((record) => [record.address, record]));
  const out: string[] = [];
  const escalate: { task: Json; text: string }[] = [];
  for (const task of tasks.list()) {
    if (!STALLABLE.includes(task.status) || typeof task.owner !== "string" || !task.owner) continue;
    // The watchdog's own lines are not progress, so a wake never resets its episode.
    const progressAt = Math.max(task.created ?? 0, ...(task.progress ?? []).filter((item: Json) => item.by !== STALL_BY).map((item: Json) => item.at ?? 0));
    const prior = before[task.id]?.progressAt === progressAt ? before[task.id] : undefined;
    if (prior) episodes[task.id] = prior;
    const record = records.get(task.owner);
    const gone = !record || record.status === "ended" || Boolean(record.down);
    if (!gone && (record.status !== "idle" || record.run)) continue;
    const idleMs = now - Math.max(progressAt, gone ? 0 : record.lastTurnAt ?? record.updatedAt ?? 0);
    if (idleMs < thresholdMs) continue;
    const episode = episodes[task.id] = prior ?? { progressAt };
    const minutes = Math.round(idleMs / 60_000);
    if (!gone && episode.wokeAt === undefined) {
      const text = `Task ${task.id} ("${task.title}") is ${task.status} under you, but it has had no progress and you no turn for ${minutes} min. Continue it from your pad and the task's progress, or record on the task what blocks it.`;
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
      try { await notify(pm, text); told = true; out.push(`stall: told PM ${pm} about ${ids}`); } catch (error) { out.push(`stall: could not tell PM ${pm} about ${ids}: ${(error as Error).message}`); }
    }
    if (!pms.length) out.push(`stall: no factory PM to tell about ${ids}`);
    if (told) for (const { task } of escalate) episodes[task.id].pmAt = now;
  }
  writeFileAtomic(file, `${JSON.stringify(episodes)}\n`);
  return out;
}
