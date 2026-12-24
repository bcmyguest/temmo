// Continue: a new session that starts from the work another session's sandbox saved on the host (lib/saved-work.ts), with
// that session's task and last report in its first prompt. The old session and its sandbox stay as they are.
import { hostSaved, savedSummary } from "../lib/saved-work.ts";
import { newBoxSuffix } from "../lib/session-box.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and workflow inputs are JSON
type Json = any;

const TASK_MAX = 12_000;
// How long a continue waits for one more save from the old sandbox, which may be dead.
const LAST_SAVE_MS = 10_000;

export type ContinueSeams = {
  env: NodeJS.ProcessEnv;
  fail: (status: number, message: string) => never;
  recordOf: (address: string) => Json;
  liveOf: (address: string) => Json;
  saveSession: (s: Json, timeoutMs?: number) => Promise<void>;
  startInput: (s: Json) => Promise<Json>;
  rootOf: (project: string) => string;
};

const cut = (text: string) => (text.length > TASK_MAX ? `${text.slice(0, TASK_MAX)}\n[cut]` : text);

/** What the first prompt says about the session it continues. */
export function continueNote({ from, sha, summary, unsaved, task, report }: { from: string; sha: string; summary: string; unsaved: string; task: string; report?: { outcome: string; text: string } }): string {
  return [
    `[temmo] This session continues the work of ${from}. Your worktree starts at ${sha.slice(0, 12)}, its saved work${summary ? `: ${summary}` : ""}.`,
    "Edits it had not committed are the last commit, titled \"uncommitted work saved from a sandboxed session\"; amend or split that commit as you see fit.",
    unsaved,
    task && `Its task was:\n${cut(task)}`,
    report && `Its last report (${report.outcome}), written by that agent:\n${report.text || "(no text)"}`,
  ].filter(Boolean).join("\n\n");
}

/** Resolves a start's `continue` into the worktree pick and the note for the first prompt; refuses what cannot continue. */
export function createContinue({ env, fail, recordOf, liveOf, saveSession, startInput, rootOf }: ContinueSeams) {
  return async function resolve(project: string, place: string, from: Json): Promise<{ pick: Json; continues: Json; old: Json }> {
    const old = typeof from === "string" ? recordOf(from) : null;
    if (!old || old.project !== project) fail(404, `continue: no session ${String(from)} in this project`);
    if (old.builder) fail(409, "continue: a builder's work continues through its task");
    if (old.place !== "openshell") fail(409, `continue: ${from} ran on this machine; its work is in ${old.cwd}`);
    if (place === "folder") fail(400, "continue needs place openshell or worktree");
    const live = liveOf(from);
    if (live) await saveSession(live, LAST_SAVE_MS);
    const saved = await hostSaved({ root: rootOf(project), cwd: old.cwd, label: old.label, env });
    if (!saved) return fail(409, `continue: nothing of ${from} is saved on this machine`);
    const record = live?.record ?? old;
    const input = await startInput({ record });
    const task = [input?.prompt, input?.continues?.task && `Before that, ${input.continues.from} had this task:\n${input.continues.task}`].filter(Boolean).join("\n\n");
    const unsaved = record.saveFailed ? `Its last save failed (${record.saveFailed.reason}), so later edits may be missing; tell whoever gave you this task.`
      : saved.loose ? "" : "Only its commits had reached this machine; uncommitted edits are missing.";
    const context = continueNote({ from, sha: saved.sha, summary: record.saved ? savedSummary(record.saved) : "", unsaved, task, report: record.lastReport });
    return { old: record, pick: { base: saved.sha, ...(place === "openshell" ? { box: newBoxSuffix() } : {}) }, continues: { from, sha: saved.sha, task: cut(task), context } };
  };
}
