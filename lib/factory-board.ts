// The factory tick's board reconcile: the task store follows what happened outside the merge sweep. A PR merged or
// closed by hand moves its task; a decided task keeps no owner from a session that is gone; a team draft PR nobody
// touched for days closes and hands its task back to the lanes; under AFK auto mode no task question waits on the operator.
import { execRun, type LandRun } from "./land.ts";
import { autoAnswers, type Mode } from "./mode.ts";
import { prTask, runOfBranch } from "./merge-sweep.ts";
import { AUTO_ANSWER } from "./questions.ts";
import { wholeNotes } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON, run files and task records
type Json = any;
type Tasks = { list(): Json[]; update(id: string, patch: Json): Promise<Json> };
type RunOf = (id: string) => Json | undefined;

export const STALE_DRAFT_DAYS = 3;
const DAY_MS = 86_400_000;
// The PRs the reconcile reads: enough to cover every PR a task on the board still names.
const PR_LIMIT = "400";
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
// "PR #N" in a note names PR N of this repo, as a URL does, and so do the merge sweep's "bounced #N" and "review requested #N";
// a bare #N does not, and neither does a "close PR #N" request.
const PR_REF = /(?<!close )\b(?:PR|bounced|review requested) #(\d+)\b/gi;
// A task note asking the tick to close an open team PR: "close PR #N: <why>".
const CLOSE_REQUEST = /\bclose PR #(\d+)\b:?\s*(.*)/gi;
// Writers whose newest note on a blocked task means the task waits on a merge step, not on its blockers.
const MERGE_WRITERS = ["merge-sweep", "land"];
// A task in one of these whose newest linked PR merged is done.
const DONE_FROM = ["review", "blocked"];
// Askers whose task question is a merge decision (lib/merge-sweep.ts, mergeHold in lib/land.ts).
const MERGE_ASKERS = ["merge-sweep", "land"];
const CHILD_RUN = /^run:/;

/** Every PR of the repo, newest first, with what the reconcile reads; gh runs in cwd. */
export async function listPrs(cwd: string, run: LandRun = execRun): Promise<Json[]> {
  const result = await run("gh", ["pr", "list", "--state", "all", "--limit", PR_LIMIT, "--json", "number,url,state,isDraft,headRefName,isCrossRepository,updatedAt,title,files"], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh pr list failed: ${String(result.stderr ?? "").trim().split("\n").at(-1) || `exit ${result.status}`}`);
  return JSON.parse(String(result.stdout));
}

/** The session addresses that hold a role in a running or suspended run; child runs (run:<id>) are not sessions. */
export function liveSessions(runs: Json[]): Set<string> {
  const out = new Set<string>();
  for (const run of runs) {
    if (run?.status !== "running" && run?.status !== "suspended") continue;
    for (const address of [...Object.values({ ...run.instances }).flat(), ...Object.values({ ...run.sessions })]) {
      if (typeof address === "string" && address && !CHILD_RUN.test(address)) out.add(address);
    }
  }
  return out;
}

/**
 * Clears stale owners so a lane reads the task as unclaimed: a decided task keeps its owner only while that session holds
 * a role in a live run (decided means nobody builds it); a blocked task keeps it while the session is live in the runner
 * or holds such a role. `sessions` undefined (runner unreachable) leaves blocked tasks alone.
 */
export async function releaseStaleOwners(tasks: Tasks, { roles, sessions }: { roles: Set<string>; sessions?: Set<string> }, by: string): Promise<string[]> {
  const out: string[] = [];
  for (const task of tasks.list()) {
    if (typeof task.owner !== "string" || !task.owner || roles.has(task.owner)) continue;
    if (task.status === "blocked" ? !sessions || sessions.has(task.owner) : task.status !== "decided") continue;
    const why = task.status === "decided" ? "holds no role in a live run" : "is no live session";
    await tasks.update(task.id, { owner: null, progress: { by, text: `owner cleared: ${task.owner} ${why}; any lane may claim this task` } });
    out.push(`unowned: ${task.id} (was ${task.owner})`);
  }
  return out;
}

/** The listed PRs one note names, in the order it names them. */
function prsIn(text: string, byUrl: Map<string, Json>, byNumber: Map<number, Json>): Json[] {
  const found: { at: number; pr: Json }[] = [];
  for (const match of text.matchAll(PR_URL)) if (byUrl.has(match[0])) found.push({ at: match.index ?? 0, pr: byUrl.get(match[0]) });
  for (const match of text.matchAll(PR_REF)) if (byNumber.has(Number(match[1]))) found.push({ at: match.index ?? 0, pr: byNumber.get(Number(match[1])) });
  return found.sort((a, b) => a.at - b.at).map((item) => item.pr);
}

/** Every listed PR the task's progress names, oldest mention first, each once at its newest mention. */
export function linkedPrs(task: Json, prs: Json[]): Json[] {
  const byUrl = new Map(prs.filter((pr) => typeof pr?.url === "string").map((pr) => [pr.url, pr]));
  const byNumber = new Map(prs.filter((pr) => Number.isInteger(pr?.number)).map((pr) => [pr.number, pr]));
  const order: Json[] = [];
  for (const entry of wholeNotes<Json>(task.progress)) {
    for (const pr of prsIn(String(entry?.text ?? ""), byUrl, byNumber)) {
      const at = order.indexOf(pr);
      if (at >= 0) order.splice(at, 1);
      order.push(pr);
    }
  }
  return order;
}

/**
 * Moves tasks whose newest linked PR (a PR URL or "PR #N" in progress) settled outside the merge sweep: merged moves a task in
 * review or blocked to done; closed unmerged moves a task in review back to decided with no owner.
 */
export async function reconcilePrTasks(tasks: Tasks, prs: Json[], by: string): Promise<string[]> {
  const out: string[] = [];
  for (const task of tasks.list()) {
    const pr = linkedPrs(task, prs).at(-1);
    if (!pr) continue;
    if (pr.state === "MERGED" && DONE_FROM.includes(task.status)) {
      await tasks.update(task.id, { status: "done", progress: { by, text: `reconciled: ${pr.url} merged` } });
      out.push(`done: ${task.id} (#${pr.number} merged)`);
    } else if (pr.state === "CLOSED" && task.status === "review") {
      await tasks.update(task.id, { status: "decided", owner: null, progress: { by, text: `reconciled: ${pr.url} closed unmerged; back to decided for a lane to continue from ${pr.headRefName}` } });
      out.push(`decided: ${task.id} (#${pr.number} closed unmerged)`);
    }
  }
  return out;
}

/**
 * Closes each open draft team/* PR with no activity for `days`, keeping its branch, and puts its task (prTask) back to
 * decided with no owner and a note naming the branch. A task a lane is building keeps its draft. In shadow, logs only.
 */
export async function closeStaleDrafts({ prs, tasks, runOf, cwd, days, live, by, now = Date.now(), run = execRun }: {
  prs: Json[]; tasks: Tasks; runOf: RunOf; cwd: string; days: number; live: boolean; by: string; now?: number; run?: LandRun;
}): Promise<string[]> {
  const out: string[] = [];
  for (const pr of prs) {
    if (pr.state !== "OPEN" || !pr.isDraft || !String(pr.headRefName).startsWith("team/")) continue;
    const idle = now - Date.parse(pr.updatedAt);
    if (!(idle >= days * DAY_MS)) continue;
    const runId = runOfBranch(String(pr.headRefName));
    const task = prTask(tasks.list(), pr, runId ? runOf(runId) : undefined, "merge-sweep", runOf);
    if (task?.status === "building") continue;
    const idleDays = Math.floor(idle / DAY_MS);
    if (!live) { out.push(`would close draft #${pr.number} (${idleDays} days idle)${task ? `, release ${task.id}` : ""}`); continue; }
    const comment = `Closing: a draft with no activity for ${idleDays} days. The branch ${pr.headRefName} stays${task ? `; task ${task.id} is back to decided so a lane can continue from it` : ""}.`;
    const closed = await run("gh", ["pr", "close", String(pr.number), "--comment", comment], { cwd, encoding: "utf8" });
    if (closed.status !== 0) { out.push(`could not close draft #${pr.number}: ${String(closed.stderr ?? "").trim().split("\n").at(-1) || `exit ${closed.status}`}`); continue; }
    if (task && task.status !== "done") {
      await tasks.update(task.id, { status: "decided", owner: null, progress: { by, text: `released: draft ${pr.url} closed after ${idleDays} days idle; continue from branch ${pr.headRefName}` } });
    }
    out.push(`closed draft #${pr.number} (${idleDays} days idle)${task ? `, released ${task.id}` : ""}`);
  }
  return out;
}

/**
 * Moves each blocked task whose blockers are all done back to decided, unless it waits on an open question or its
 * newest note is a merge step (a refused or held merge waits on a rebase or the operator, not on blockers).
 */
export async function unblockTasks(tasks: Tasks, by: string): Promise<string[]> {
  const status = new Map(tasks.list().map((task) => [task.id, task.status]));
  const out: string[] = [];
  for (const task of tasks.list()) {
    if (task.status !== "blocked" || !task.blockers?.length || !task.blockers.every((id: string) => status.get(id) === "done")) continue;
    if ((task.question && !task.question.answer) || MERGE_WRITERS.includes(task.progress?.at(-1)?.by)) continue;
    await tasks.update(task.id, { status: "decided", progress: { by, text: `unblocked: every blocker is done (${task.blockers.join(", ")})` } });
    out.push(`decided: ${task.id} (blockers done)`);
  }
  return out;
}

/**
 * Closes each open PR a task names that no longer carries work: the task names a newer PR (open or merged) after it, or
 * the task is done and another PR it names merged. A done task with no merged PR keeps its open PR: its work never
 * landed. The branch stays. In shadow, logs only.
 */
export async function closeObsoletePrs({ prs, tasks, cwd, live, run = execRun }: { prs: Json[]; tasks: Tasks; cwd: string; live: boolean; run?: LandRun }): Promise<string[]> {
  const out: string[] = [];
  const closed = new Set<number>();
  for (const task of tasks.list()) {
    const linked = linkedPrs(task, prs);
    for (const [at, pr] of linked.entries()) {
      if (pr.state !== "OPEN" || closed.has(pr.number)) continue;
      // A newer PR supersedes this one only when it changes every file this one changes; other PRs of the task go to the PM.
      const newer = linked.slice(at + 1).find((other) => other.number > pr.number && (other.state === "OPEN" || other.state === "MERGED") && covers(other, pr));
      const landed = linked.find((other) => other.state === "MERGED");
      const why = newer ? `superseded by #${newer.number} for task ${task.id}` : task.status === "done" && landed ? `task ${task.id} is done; #${landed.number} merged` : "";
      if (!why) continue;
      closed.add(pr.number);
      if (!live) { out.push(`would close #${pr.number}: ${why}`); continue; }
      const result = await run("gh", ["pr", "close", String(pr.number), "--comment", `Closing: ${why}. The branch ${pr.headRefName} stays; reopen this PR if it still carries work.`], { cwd, encoding: "utf8" });
      out.push(result.status === 0 ? `closed #${pr.number}: ${why}` : `could not close #${pr.number}: ${String(result.stderr ?? "").trim().split("\n").at(-1) || `exit ${result.status}`}`);
    }
  }
  return out;
}

/** Whether PR a changes every file PR b changes; false when either file list is unknown. */
function covers(a: Json, b: Json): boolean {
  if (!Array.isArray(a?.files) || !Array.isArray(b?.files)) return false;
  const paths = new Set(a.files.map((file: Json) => file?.path));
  return b.files.every((file: Json) => paths.has(file?.path));
}

/**
 * Closes each open team/* PR a task note asks to close ("close PR #N: <why>"), with the note's author, task and reason as
 * the comment. The PM uses this for duplicates and abandoned work the reconcile cannot settle. The branch stays. In shadow, logs only.
 * A request naming replacement PRs that all lack some of its files keeps the PR open and notes the missing files once.
 */
export async function closeRequestedPrs({ prs, tasks, cwd, live, run = execRun, skip = new Set() }: { prs: Json[]; tasks: Tasks; cwd: string; live: boolean; run?: LandRun; skip?: Set<number> }): Promise<string[]> {
  const out: string[] = [];
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  const done = new Set<number>(skip);
  for (const task of tasks.list()) {
    for (const entry of wholeNotes<Json>(task.progress)) {
      for (const match of String(entry?.text ?? "").matchAll(CLOSE_REQUEST)) {
        const pr = byNumber.get(Number(match[1]));
        if (!pr || pr.state !== "OPEN" || !String(pr.headRefName).startsWith("team/") || done.has(pr.number)) continue;
        done.add(pr.number);
        // A request acts once: a PR reopened after it stays open until a newer request.
        if (await reopenedSince(run, cwd, pr.number, Number(entry.at) || 0)) continue;
        const why = `${entry.by ?? "someone"} on task ${task.id}: ${match[2].trim() || "no reason given"}`;
        // A named replacement must carry the PR's files; otherwise closing drops unique work, whatever the note claims.
        const named = [...match[2].matchAll(/#(\d+)/g)].map((ref) => byNumber.get(Number(ref[1]))).filter((other) => other && other.number !== pr.number);
        const lost = named.map((other) => ({ other, files: missingFiles(pr, other) }));
        if (lost.length && lost.every((item) => item.files.length)) {
          const kept = `kept #${pr.number} open: ${lost.map((item) => `#${item.other.number} lacks ${item.files.slice(0, 5).join(", ")}${item.files.length > 5 ? "…" : ""}`).join("; ")}`;
          if (task.progress.some((note: Json) => String(note?.text ?? "").startsWith(`kept #${pr.number} open:`) && Number(note.at) >= (Number(entry.at) || 0))) continue;
          out.push(kept);
          if (live) await tasks.update(task.id, { progress: { by: "factory-tick", text: `${kept}. Move that work to the replacement first, then ask again.` } });
          continue;
        }
        if (!live) { out.push(`would close #${pr.number}: ${why}`); continue; }
        const result = await run("gh", ["pr", "close", String(pr.number), "--comment", `Closing at the request of ${why}. The branch ${pr.headRefName} stays; reopen this PR if it still carries work.`], { cwd, encoding: "utf8" });
        out.push(result.status === 0 ? `closed #${pr.number}: ${why}` : `could not close #${pr.number}: ${String(result.stderr ?? "").trim().split("\n").at(-1) || `exit ${result.status}`}`);
      }
    }
  }
  return out;
}

/** Whether PR number was reopened after the time at (ms); a failed lookup counts as reopened, so nothing closes on a guess. */
async function reopenedSince(run: LandRun, cwd: string, number: number, at: number): Promise<boolean> {
  const result = await run("gh", ["api", `repos/{owner}/{repo}/issues/${number}/events`, "--paginate", "--jq", '.[] | select(.event == "reopened") | .created_at'], { cwd, encoding: "utf8" });
  if (result.status !== 0) return true;
  return String(result.stdout ?? "").split("\n").some((line) => Date.parse(line.trim()) > at);
}

/** The files PR a changes that PR b does not; empty when either file list is unknown. */
function missingFiles(a: Json, b: Json): string[] {
  if (!Array.isArray(a?.files) || !Array.isArray(b?.files)) return [];
  const paths = new Set(b.files.map((file: Json) => file?.path));
  return a.files.map((file: Json) => String(file?.path)).filter((path: string) => !paths.has(path));
}

/** What the PM must settle among open team/* PRs: tasks with several open PRs, and PRs no task names. Empty when nothing. */
export function openPrReport(tasks: Tasks, prs: Json[]): string {
  const open = prs.filter((pr) => pr.state === "OPEN" && String(pr.headRefName).startsWith("team/"));
  const named = new Set<number>();
  const lines: string[] = [];
  for (const task of tasks.list()) {
    const linked = linkedPrs(task, open);
    for (const pr of linked) named.add(pr.number);
    if (linked.length < 2) continue;
    // Each older PR names the files the newest lacks: closing it drops them, so the PM moves them first or keeps it.
    const newest = linked.reduce((a, b) => (b.number > a.number ? b : a));
    const older = linked.filter((pr) => pr !== newest).map((pr) => {
      const lost = missingFiles(pr, newest);
      return lost.length ? `#${pr.number} changes ${lost.length} file(s) #${newest.number} lacks: ${lost.slice(0, 5).join(", ")}${lost.length > 5 ? ", …" : ""}` : `#${pr.number} is covered by #${newest.number}`;
    });
    lines.push(`task ${task.id} has ${linked.length} open PRs (${older.join("; ")})`);
  }
  for (const pr of open) if (!named.has(pr.number)) lines.push(`#${pr.number} (${pr.headRefName}, ${pr.title ?? ""}) names no task`);
  return lines.join("; ");
}

/**
 * Answers each open task question AFK auto mode answers (mode.ts autoAnswers; a merge-sweep or land ask is a merge
 * decision): the first option, which askers list as their recommendation, else the auto-mode note. Returns what it answered.
 */
export async function autoAnswerTasks(tasks: Tasks, mode: Mode | null | undefined, by: string): Promise<{ id: string; question: string; answer: string; options?: string[] }[]> {
  const out: { id: string; question: string; answer: string; options?: string[] }[] = [];
  for (const task of tasks.list()) {
    const question = task.question;
    if (!question || question.answer || task.status === "done") continue;
    const options: string[] = Array.isArray(question.options) ? question.options : [];
    const kind = MERGE_ASKERS.includes(question.by) ? "merge" : undefined;
    if (!autoAnswers(mode, { options: options.length > 0, ...(kind ? { kind } : {}) })) continue;
    const answer = options[0] ?? AUTO_ANSWER;
    await tasks.update(task.id, { answer: { text: answer, by } });
    out.push({ id: task.id, question: String(question.text), answer, ...(options.length ? { options } : {}) });
  }
  return out;
}
