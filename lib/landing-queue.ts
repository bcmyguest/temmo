// The queue of landings on each host worktree, and how a runner stop ends it: the one under way finishes, no other starts.
import { realpathSync } from "node:fs";

// The last landing queued on each host worktree, by its real path: a symlinked path names the same worktree.
const landsInFlight = new Map<string, Promise<void>>();

// Every landing, release and merge into a host worktree under way; a runner stop waits for them.
const working = new Set<Promise<unknown>>();

const realOr = (file: string) => { try { return realpathSync(file); } catch { return file; } };

/** Makes a runner stop wait for work that changes a host worktree. */
export function track<T>(work: Promise<T>): Promise<T> {
  working.add(work);
  void work.catch(() => {}).then(() => working.delete(work));
  return work;
}

/** Resolves once no landing or release is under way. */
export async function landingsSettled(): Promise<void> {
  while (working.size) await Promise.allSettled(working);
}

/** Tells whether the runner is stopping: no landing may start on a host worktree from then on. */
export type Stopping = () => boolean;

/** A landing the stopping runner did not start: the sandbox still holds the work and the next start lands it. */
export class LandingDeferred extends Error {
  constructor() { super("the runner is stopping; the work stays in the sandbox for its next start"); }
}

/** Throws once the runner is stopping, so a landing ends before it touches the host worktree. */
export function unlessStopping(stopping?: Stopping): void {
  if (stopping?.()) throw new LandingDeferred();
}

/** Runs landings on one worktree one at a time: two git fetches and merges into it race, and the loser reads as work that did not land. */
export function landInTurn<T>(cwd: string, land: () => Promise<T>, stopping?: Stopping): Promise<T> {
  const worktree = realOr(cwd);
  const landed = track((landsInFlight.get(worktree) ?? Promise.resolve()).then(() => { unlessStopping(stopping); return land(); }));
  const tail = landed.then(() => undefined, () => undefined);
  landsInFlight.set(worktree, tail);
  void tail.then(() => { if (landsInFlight.get(worktree) === tail) landsInFlight.delete(worktree); });
  return landed;
}
