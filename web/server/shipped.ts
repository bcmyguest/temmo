import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { COMMIT_ID } from "../../lib/build-review.ts";
import { gitConfigFile } from "../../lib/git-config-file.ts";
import { acceptedAt, pendingAt, seenAt } from "../../lib/shipped.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON
type Json = any;
type MainState = { tip?: string; at: number; commits: Map<string, boolean> };
/** A reviewed task whose commit is on origin/main. */
export type Shipped = { project: string; id: string; title: string; commit: string; at: number };
/** A build the operator has not checked in on: accepted, its commit on origin/main, and what its check-in row shows. */
export type ShippedBuild = Shipped & { priority?: string; by?: string; note?: string; branch?: string; files?: Json[]; insertions?: number; deletions?: number; more?: number; criteria?: string; check?: string };

const MAIN = "refs/remotes/origin/main";
const FULL_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const checkouts = new Map<string, MainState>();
const options = { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] } satisfies ExecFileSyncOptionsWithStringEncoding;

const textOf = (file: string): string => { try { return readFileSync(file, "utf8"); } catch { return ""; } };

/** origin/main's commit from git's own files; "" leaves it to git (another ref store, or no such branch). */
function tipFromFiles(root: string): string {
  const config = gitConfigFile(root);
  if (!config) return "";
  const loose = textOf(join(dirname(config), MAIN)).trim();
  if (FULL_ID.test(loose)) return loose;
  const packed = textOf(join(dirname(config), "packed-refs")).split("\n").find(line => line.endsWith(" " + MAIN))?.split(" ")[0] ?? "";
  return FULL_ID.test(packed) ? packed : "";
}

const contains = (root: string, tip: string, commit: string): boolean | undefined => {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", commit, tip], { ...options, cwd: root });
    return true;
  } catch (error) {
    return (error as { status?: number }).status === 1 ? false : undefined;
  }
};

/** What the last tip held still holds for a tip built on it; a rewritten main starts over. */
function carried(root: string, tip: string | undefined, previous: MainState | undefined): Map<string, boolean> {
  if (!previous || tip === previous.tip) return previous?.commits ?? new Map();
  const landed = [...previous.commits].filter(([, on]) => on);
  return tip && previous.tip && landed.length && contains(root, tip, previous.tip) ? new Map(landed) : new Map();
}

function mainState(root: string): MainState {
  const now = Date.now();
  const previous = checkouts.get(root);
  if (previous && now - previous.at < 2000) return previous;
  let tip: string | undefined = tipFromFiles(root) || undefined;
  if (!tip) try {
    tip = execFileSync("git", ["rev-parse", "--verify", MAIN + "^{commit}"], { ...options, cwd: root }).trim();
  } catch {}
  const state = { tip, at: now, commits: carried(root, tip, previous) };
  if (checkouts.size >= 32) checkouts.clear();
  checkouts.set(root, state);
  return state;
}

/** Whether a commit is an ancestor of origin/main in this checkout; false while origin/main is unknown. */
export function onMain(root: string): (commit: string) => boolean {
  const { tip, commits } = mainState(root);
  return commit => {
    if (!tip) return false;
    if (!commits.has(commit)) {
      const on = contains(root, tip, commit);
      if (on !== undefined) commits.set(commit, on);
    }
    return commits.get(commit) === true;
  };
}

/** Each task whose review packet passes `keep` and whose commit is on origin/main, with the time `keep` gave it. */
function landedReviews(tasks: Json[], root: string, keep: (review: Json) => number): { task: Json; at: number }[] {
  const landed = onMain(root);
  return tasks.flatMap(task => {
    const at = COMMIT_ID.test(task?.review?.commit) ? keep(task.review) : 0;
    return at && landed(task.review.commit) ? [{ task, at }] : [];
  });
}

/** Every reviewed task whose commit is on origin/main, accepted or not. */
export function shippedTasks(backend: { list: () => Json[] } | null | undefined, project: string, root: string | undefined): Shipped[] {
  if (!backend || !root) return [];
  let tasks: Json[];
  try { tasks = backend.list(); } catch { return []; }
  return landedReviews(tasks, root, review => review.decision?.at ?? review.at)
    .map(({ task, at }) => ({ project, id: task.id, title: task.title, commit: task.review.commit, at }));
}

/**
 * The builds the operator has not checked in on, newest first: the review packet is accepted and its commit is on
 * origin/main. An accepted packet whose commit has not landed yet, and a packet awaiting a decision, stay out.
 * Builds accepted at or before `since` (the check-in moment) are dropped unless their commit is in `pending`: it had
 * not landed at that check-in.
 */
export function shippedBuilds(tasks: Json[], project: string, root: string | undefined, since = 0, pending: Set<string> = new Set()): ShippedBuild[] {
  if (!root) return [];
  const fresh = (review: Json) => {
    const at = acceptedAt(review);
    return at > since || (at && pending.has(review.commit)) ? at : 0;
  };
  return landedReviews(tasks, root, fresh).map(({ task, at }) => {
    const review = task.review;
    return {
      project, id: task.id, title: task.title,
      ...(task.priority ? { priority: task.priority } : {}),
      commit: review.commit, at,
      ...(review.decision.by ? { by: review.decision.by } : {}),
      ...(review.decision.note ? { note: review.decision.note } : {}),
      ...(review.branch ? { branch: review.branch } : {}),
      ...(review.files ? { files: review.files, insertions: review.insertions, deletions: review.deletions, more: review.more ?? 0 } : {}),
      ...(review.criteria ? { criteria: review.criteria } : {}),
      ...(review.check?.text ? { check: review.check.text } : {}),
    };
  }).sort((a, b) => b.at - a.at);
}

/** The project's builds since its check-in, read from the store: Home's Shipped strip and the Tasks view share this. */
export function shippedSinceCheckIn(backend: Json, project: string, root: string | undefined): ShippedBuild[] {
  if (!backend || !root) return [];
  let doc: Json;
  try { doc = backend.projectBoard ? backend.projectBoard() : { tasks: backend.list() }; } catch { return []; }
  return shippedBuilds(doc.tasks, project, root, seenAt(doc), pendingAt(doc));
}
