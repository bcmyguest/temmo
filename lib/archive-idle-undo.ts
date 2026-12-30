/**
 * Undo of the daily idle archive sweep (`temmo thread archive-idle --undo`): restores exactly the threads one
 * recorded sweep archived. Each recorded thread is re-fetched and restored to the status it held before the archive
 * only while its current stamp still matches the one the archive wrote (lib/threads.ts update always stamps
 * updated_at), so a thread the operator or a session touched since the sweep is left alone. Undo keeps the sweep's
 * time and empties the list: the project still counts as swept, and a second undo has nothing to do.
 */
import { readSweepState, writeSweepState, type ArchivedThread, type SweepClient, type SweepRecord } from "./archive-idle.ts";
import { threadClient } from "./thread-routes.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- thread rows are JSON
type Json = any;

export type UndoDeps = { client?: (cfg: Json) => SweepClient };
export type UndoResult = { project: string; record: SweepRecord | null; restored: ArchivedThread[]; skipped: ArchivedThread[] };

/** Restores the last recorded sweep of one project; a missing record restores nothing and changes no state. */
export async function undoIdleSweep(cfg: Json, { env = process.env, deps = {} }: { env?: NodeJS.ProcessEnv; deps?: UndoDeps } = {}): Promise<UndoResult> {
  const state = readSweepState(env);
  const record = state[cfg.project];
  if (!record) return { project: cfg.project, record: null, restored: [], skipped: [] };
  const items = Array.isArray(record.archived) ? record.archived : [];
  // An already-empty list has nothing to undo: the record stays exactly as it is.
  if (!items.length) return { project: cfg.project, record, restored: [], skipped: [] };
  const client = deps.client?.(cfg) || threadClient(cfg);
  const restored: ArchivedThread[] = [];
  const skipped: ArchivedThread[] = [];
  for (const item of items) {
    const thread = await client.get(item.id).catch(() => null);
    // Gone, no longer archived, or touched since the archive wrote its stamp: left as it is now.
    if (!thread || thread.status !== "archived" || Number(thread.updatedAt) !== Number(item.updatedAt)) {
      skipped.push(item);
      continue;
    }
    await client.update(item.id, { status: item.status });
    restored.push(item);
  }
  // The sweep's time stays so the project still counts as swept; the list is emptied so one undo undoes one sweep.
  writeSweepState({ [cfg.project]: { at: Number(record.at), archived: [] } }, env);
  return { project: cfg.project, record, restored, skipped };
}
