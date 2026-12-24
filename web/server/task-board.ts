// The task board for the UI snapshot: each task with its owner's presence, its last progress line and its review packet.

import { reviewIsCurrent } from "../../lib/build-review.ts";
import { pendingAt, seenAt } from "../../lib/shipped.ts";
import { wholeNotes } from "../../lib/tasks.ts";
import { shippedBuilds } from "./shipped.ts";

// The board renders every card on each push; one branch-tip read per checkout per window is enough for a stale badge.
const TIP_TTL_MS = 2000;

// oxlint-disable-next-line typescript/no-explicit-any -- task records, agents, runs and sessions are JSON from their stores
type Json = any;
type ReviewContext = { root: string; project: string };
/** The snapshot's task board; error replaces the tasks when the store is unreadable. */
export type Board = { tasks: Json[]; outcomes?: Json; shipped?: Json[]; seen?: number; error?: string };

/** The review packet a card and its review view read; `stale` and the diff link are derived, never stored. */
function reviewOf(task: Json, context: ReviewContext | undefined): Json {
  const packet = task.review;
  if (!context || !packet) return undefined;
  return {
    submission: packet.submission, commit: packet.commit, base: packet.base, branch: packet.branch,
    criteria: packet.criteria, check: packet.check, files: packet.files,
    insertions: packet.insertions, deletions: packet.deletions, more: packet.more, at: packet.at,
    ...(packet.decision ? { decision: packet.decision } : {}),
    stale: !reviewIsCurrent(context.root, packet, { ttlMs: TIP_TTL_MS }),
    diff: "/api/review-diff?" + new URLSearchParams({ project: context.project, id: task.id, submission: packet.submission }),
  };
}

/** Tasks in review whose packet the operator can accept or return now: undecided, and its branch still at that commit. */
export function awaitingReviews(backend: Json, context: ReviewContext): Json[] {
  let list: Json[];
  // An unreadable store is reported by taskBoard.
  try { list = backend.list(); } catch { return []; }
  return list.filter(task => task.status === "review" && task.review && !task.review.decision)
    .map(task => ({ id: task.id, title: task.title, status: task.status, blockers: task.blockers, updated: task.updated,
      ...(task.owner ? { owner: task.owner } : {}),
      ...(task.priority ? { priority: task.priority } : {}), review: reviewOf(task, context) }))
    .filter(task => !task.review.stale);
}

/** Tasks of a project backend; an unreadable store reports its error instead of tasks. */
export function taskBoard(
  backend: Json, agents: Json[] = [], runs: Json[] = [], sessions: Json[] = [], previousBuilder: (task: Json) => Json = () => null,
  assignment?: (task: Json, sessions: Json[]) => Json, reviewContext?: ReviewContext,
): Board {
  if (!backend) return { tasks: [] };
  let doc: Json;
  try {
    doc = backend.projectBoard ? backend.projectBoard() : { tasks: backend.list() };
  } catch (err) {
    return { tasks: [], error: (err as Error).message };
  }
  const { tasks: list, outcomes } = doc as { tasks: Json[]; outcomes?: Json[] };
  // The check-in list: builds accepted and landed on origin/main since the operator last looked (shared with Home).
  const seen = seenAt(doc);
  const shipped = reviewContext ? shippedBuilds(list, reviewContext.project, reviewContext.root, seen, pendingAt(doc)) : [];
  const owners = new Map(agents.map(agent => [agent.id, agent]));
  const runOf = new Map(runs.map(run => [run.id, run.sessions?.[run.active] || ""]));
  const sessionOf = new Map<string, Json>();
  for (const session of sessions) {
    if (!session.taskId || session.status === "ended") continue;
    const previous = sessionOf.get(session.taskId);
    if (!previous || session.createdAt > previous.createdAt) sessionOf.set(session.taskId, session);
  }
  return {
    ...(outcomes ? { outcomes } : {}),
    shipped,
    seen,
    tasks: list.map(task => {
      const owner = task.owner || sessionOf.get(task.id)?.address;
      const previous = previousBuilder(task);
      const continuation = previous && !sessions.some(session => session.status !== "ended"
        && (session.cwd === previous.worktree || session.address === owner));
      const review = reviewOf(task, reviewContext);
      return {
        ...(continuation ? { previousHarness: (owner || previous.address)?.split("#")[0] || previous.harness } : {}),
        id: task.id,
        title: task.title,
        ...(task.priority ? { priority: task.priority } : {}),
        ...(owner && !task.owner ? { inferredOwner: true } : {}),
        status: task.status,
        ...(task.detail ? { detail: task.detail } : {}),
        blockers: task.blockers,
        ...(owner ? { owner, ownerOnline: owners.get(owner)?.online === true } : {}),
        ...(task.status === "building" && owner && owners.get(owner)?.runningJobs > 0
          ? { ownerRunningJobs: owners.get(owner).runningJobs } : {}),
        ...(task.run ? { run: task.run } : {}),
        // The graph opens the run's active session when the task has no owner.
        ...(runOf.get(task.run) ? { runSession: runOf.get(task.run) } : {}),
        last: wholeNotes(task.progress).at(-1) ?? null,
        ...(task.question ? { question: task.question } : {}),
        ...(review ? { review } : {}),
        updated: task.updated,
        ...assignment?.(task, sessions),
      };
    }),
  };
}
