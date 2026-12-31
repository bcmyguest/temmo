// Runs the project's checks on finished attempts, one sandbox at a time (lib/check-sandbox.ts), and answers what they said.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { checkCommands, readChecks, recoverChecks, saveCheckCommands, suggestedChecks, sweepChecks, writeChecks, type StoredChecks } from "../../lib/attempt-checks.ts";
import { attemptCommit } from "../../lib/attempt-work.ts";
import { deleteCheckSandbox, runChecks, type CheckLimits } from "../../lib/check-sandbox.ts";
import { attemptRecord, readComparison } from "../../lib/comparison.ts";
import { autoDefaults, stateDir } from "../../lib/config.ts";
import { secretSeeds } from "../../lib/redact.ts";
import { runTool, sandboxCapRefusal } from "../../lib/sandbox.ts";
import { gatewayClause, type Gateway } from "../../lib/sandbox-gateway.ts";
import { childEnv } from "../../lib/sessions/launch.ts";
import { listOwned } from "../../lib/sessions/registry.ts";
import { checksActive, type AttemptChecks, type ChecksView, type Comparison } from "../lib/compare.ts";
import type { CompareProject } from "./compare-start.ts";

export type ChecksDeps = {
  env: NodeJS.ProcessEnv; now: () => number; hosted: boolean;
  rootOf: (project: CompareProject) => string; checkGateway: Gateway["check"];
  checkLimits?: Partial<CheckLimits>; checkPollMs?: number;
};
type Of = Pick<Comparison, "thread" | "base" | "attempts">;

const CAP_POLL_MS = 5_000;

export function createChecks({ env: given, now, hosted, rootOf, checkGateway, checkLimits, checkPollMs = CAP_POLL_MS }: ChecksDeps) {
  // The service may start with a bare PATH, where openshell and node are not found.
  const env: NodeJS.ProcessEnv = { ...given, PATH: childEnv(given).PATH };
  const openshell = env.TEMMO_OPENSHELL_BIN || "openshell";
  const log = (line: string) => console.error("temmo compare: " + line);
  const seeds = ({ cfg }: CompareProject) => secretSeeds(env, [autoDefaults(env)?.tokenFile], [cfg.token, cfg.operatorToken]);
  // One check sandbox at a time for the whole machine: each job waits for the one before it.
  let line: Promise<void> = Promise.resolve();

  /** Deletes the sandboxes a stopped server left, by the names it stored. */
  async function recover(): Promise<void> {
    const dir = stateDir(env);
    let projects: string[];
    try { projects = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return; }
    for (const project of projects) await recoverChecks({ stateDir: dir, project }, (name) => deleteCheckSandbox({ openshell, env, project, name, log })).catch((error: Error) => log(error.message));
  }
  const recovered = hosted ? Promise.resolve() : recover();

  async function suggested(project: CompareProject, base: string): Promise<string[]> {
    const at = (args: string[]) => runTool("git", ["-C", rootOf(project), ...args], { env });
    const shown = await at(["show", `${base}:package.json`]);
    return shown.code === 0 ? suggestedChecks(shown.stdout, (await at(["cat-file", "-e", `${base}:package-lock.json`])).code === 0) : [];
  }

  /** The commit to check, or why there is none: a session without a sandbox may have edits no commit holds. */
  async function commitOf(project: CompareProject, comparison: Of, n: number): Promise<{ commit: string; reason?: string }> {
    const row = comparison.attempts.find((item) => item.n === n);
    const record = attemptRecord(listOwned(project.cfg), { of: comparison.thread, n });
    if (!row || !record) return { commit: "", reason: "Its session is no longer on record" };
    const cwd = String(record.cwd);
    try {
      const commit = await attemptCommit({ root: rootOf(project), cwd, label: String(record.label), branch: row.branch, env });
      const loose = record.place === "openshell" ? "" : (await runTool("git", ["-C", cwd, "status", "--porcelain"], { env })).stdout.trim();
      return loose ? { commit, reason: "It ran without a sandbox and has edits that are in no commit" } : { commit };
    } catch (error) { return { commit: "", reason: (error as Error).message }; }
  }

  async function work(project: CompareProject, thread: string, start: StoredChecks): Promise<void> {
    let row = start;
    const set = (fields: Partial<StoredChecks>) => { row = { ...row, ...fields }; writeChecks(project.cfg, thread, row); };
    try {
      const down = await checkGateway();
      if (down) throw new Error(gatewayClause(down));
      while (await sandboxCapRefusal({ openshell, env })) {
        if (row.state !== "waiting") set({ state: "waiting" });
        await new Promise((next) => setTimeout(next, checkPollMs));
      }
      set({ state: "running", at: now() });
      await runChecks({
        openshell, env, project: project.cfg.project, root: rootOf(project), commit: row.commit, commands: row.commands, seeds: seeds(project), log, limits: checkLimits,
        onBox: (name) => set({ box: name || undefined }), onRun: (runs) => set({ runs: [...runs] }),
      });
      set({ state: "done", at: now() });
    } catch (error) {
      log(`checks of ${thread} ${row.n}: ${(error as Error).message}`);
      set({ state: "done", at: now(), reason: (error as Error).message });
    }
  }

  /** Queues the checks of each finished attempt that has none for its commit, or of all when `again`. */
  async function run(project: CompareProject, comparison: Of, finished: number[], again = false): Promise<void> {
    await recovered;
    const commands = checkCommands(project.cfg);
    if (!commands.length) return;
    for (const n of finished) {
      const found = await commitOf(project, comparison, n);
      const held = readChecks(project.cfg, comparison.thread).find((item) => item.n === n);
      if (held && (held.state !== "done" || (!again && held.commit === found.commit))) continue;
      const box = held?.box && !(await deleteCheckSandbox({ openshell, env, project: project.cfg.project, name: held.box, log })) ? held.box : undefined;
      const { commit, reason = box && `Its last check sandbox ${box} could not be deleted` } = found;
      const row: StoredChecks = { n, commit, commands, at: now(), runs: [], state: reason ? "done" : "queued", ...(reason ? { reason } : {}), ...(box ? { box } : {}) };
      writeChecks(project.cfg, comparison.thread, row);
      if (!reason) line = line.then(() => work(project, comparison.thread, row)).catch((error: Error) => log(error.message));
    }
  }

  const rows = (project: CompareProject, thread: string): AttemptChecks[] => readChecks(project.cfg, thread).map(({ box: _box, by: _by, ...row }) => row);

  return {
    run,
    save: (project: CompareProject, commands: unknown) => saveCheckCommands(project.cfg, commands),
    view: async (project: CompareProject, comparison: Of): Promise<ChecksView> => {
      const commands = checkCommands(project.cfg);
      return { commands, suggested: commands.length ? [] : await suggested(project, comparison.base), attempts: rows(project, comparison.thread) };
    },
    /** What an attempt's card shows of its checks. */
    state: (project: CompareProject, thread: string, n: number): boolean | "passed" => {
      const row = rows(project, thread).find((item) => item.n === n);
      if (!row) return false;
      return checksActive([row]) || (row.runs.length > 0 && !row.reason && row.runs.every((item) => item.result === "passed") ? "passed" : false);
    },
    sweep: ({ cfg }: CompareProject) => sweepChecks(cfg, (thread) => readComparison(cfg, thread) !== null),
  };
}
