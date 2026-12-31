/**
 * `temmo thread archive-idle [--dry-run | --undo]` (docs/threads.md "Archive idle threads"): the daily sweep by hand.
 * A plain run sweeps the current project when defaults.json enables it; --dry-run reports what the sweep would archive
 * without writing or posting, even while the sweep is off; --undo restores exactly the threads the last recorded
 * sweep of the project archived.
 */
import { SWEEP_GATE_MS, archiveIdleDays, archiveIdleSweepEnabled, readSweepState } from "./archive-idle.ts";
import { readClosingSince } from "./closing-since.ts";
import { sweepProject, type SweepDeps } from "./archive-idle-sweep.ts";
import { undoIdleSweep, type UndoDeps } from "./archive-idle-undo.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the project config is JSON
type Json = any;
type Streams = { write: (text: string) => void };

export const ARCHIVE_IDLE_CLI_USAGE = "temmo: usage: thread archive-idle [--dry-run | --undo]\n";

/** One line per thread a dry run or an undo names: its title, or its id when it has none. */
const named = (item: { id: string; title?: string }) => (item.title ? `${item.title} (${item.id})` : item.id);

export async function archiveIdleCli(words: string[], { env = process.env, cfg, out, err, deps = {}, undoDeps = {} }: { env?: NodeJS.ProcessEnv; cfg: Json; out: Streams; err: Streams; deps?: SweepDeps; undoDeps?: UndoDeps }): Promise<number> {
  let dryRun = false;
  let undo = false;
  for (const word of words) {
    if (word === "--dry-run") dryRun = true;
    else if (word === "--undo") undo = true;
    else {
      err.write(ARCHIVE_IDLE_CLI_USAGE);
      return 1;
    }
  }
  if (dryRun && undo) {
    err.write("temmo: thread archive-idle takes --dry-run or --undo, not both\n");
    return 1;
  }
  try {
    if (undo) return await undoReport(cfg, { env, out, deps: undoDeps });
    const days = archiveIdleDays(env);
    if (!days) {
      out.write(`archive-idle: archiveIdleDays is 0; the sweep is off\n`);
      return 0;
    }
    if (!dryRun && !archiveIdleSweepEnabled(env)) {
      out.write(`archive-idle: the sweep is off; set "archiveIdleSweep": true in defaults.json (--dry-run works either way)\n`);
      return 0;
    }
    const record = readSweepState(env)[cfg.project];
    if (!dryRun && record && Date.now() - Number(record.at) < SWEEP_GATE_MS) {
      out.write(`archive-idle: ${cfg.project} was swept today; the next sweep is due within a day\n`);
      return 0;
    }
    const result = await sweepProject(cfg, { env, deps: { since: readClosingSince(env), ...deps, dryRun } });
    if (!result) {
      out.write(`archive-idle: nothing to sweep in ${cfg.project}\n`);
      return 0;
    }
    if (dryRun) {
      out.write(result.archived.length
        ? `archive-idle (dry run): ${result.archived.length} thread(s) in ${cfg.project} idle for ${days}+ day(s):\n${result.archived.map((item) => `  ${named(item)}`).join("\n")}\n`
        : `archive-idle (dry run): nothing idle for ${days}+ day(s) in ${cfg.project}\n`);
      return 0;
    }
    out.write(result.archived.length
      ? `archive-idle: archived ${result.archived.length} thread(s) in ${cfg.project}; undo with temmo thread archive-idle --undo\n`
      : `archive-idle: nothing idle for ${days}+ day(s) in ${cfg.project}\n`);
    return 0;
  } catch (error) {
    err.write(`temmo: ${(error as Error).message}\n`);
    return 1;
  }
}

// The --undo report: what the last recorded sweep restored, and which recorded threads were left alone.
async function undoReport(cfg: Json, { env, out, deps }: { env: NodeJS.ProcessEnv; out: Streams; deps: UndoDeps }): Promise<number> {
  const result = await undoIdleSweep(cfg, { env, deps });
  if (!result.record) {
    out.write(`archive-idle: no sweep recorded for ${cfg.project}\n`);
    return 0;
  }
  if (!result.record.archived.length) {
    out.write(`archive-idle: nothing to undo for ${cfg.project}\n`);
    return 0;
  }
  // The list's own time: an empty sweep since keeps the list but moves the record's at.
  const lines = [`archive-idle: restored ${result.restored.length} thread(s) in ${cfg.project} from the sweep of ${new Date(result.record.archivedAt ?? result.record.at).toISOString()}`];
  for (const item of result.restored) lines.push(`  restored ${named(item)}`);
  for (const item of result.skipped) lines.push(`  left alone (changed since the sweep): ${named(item)}`);
  out.write(`${lines.join("\n")}\n`);
  return 0;
}
