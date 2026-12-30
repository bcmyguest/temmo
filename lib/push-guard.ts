// A push can dirty the worktree it pushes from: the repo's pre-push hook (pre-commit's end-of-file and
// trailing-whitespace fixers, run through prek) edits tracked files and refuses the push, and those edits stay
// uncommitted. Every later copy of sandbox work into that worktree then fails with "git merge failed: error: Your
// local changes to the following files would be overwritten by merge" (landCommits in lib/sandbox-claims.ts), so the
// session's commits stop reaching the host and the agent cannot see the cause from its sandbox. guardRun wraps the
// land path's run: before a git push it snapshots the dirty tracked files, and when the push fails it restores
// exactly the tracked files that became dirty during it — never the ones dirty before, never an untracked file — and
// throws with the hook's own output lines and the file names it changed, so the agent can make the same change and
// commit it.
import type { RunResult } from "./deploy-tree.ts";
import type { LandRun } from "./land.ts";

// Git's own lines in a push's output, not the hook's: the remote's answer, the transfer summary, and git's failure line.
const GIT_LINES = /^(remote:|To |! |error: failed to push|fatal:|Everything up-to-date|hint:|View it on|Updates|=[0-9]|Counting|Compressing|Writing objects|Enumerating|Resolving|Receiving)/;

/** The tracked files git reports dirty now, untracked files excluded, as paths; null when status could not be read. */
export async function dirtyTracked(run: LandRun, cwd: string): Promise<Set<string> | null> {
  // -z ends every entry in a NUL and never quotes a path, so a name holding a space, a quote or a non-ASCII letter
  // arrives as git sees it and `git restore` gets the real name; a rename or copy is followed by its source path
  // as its own entry, which is not a dirty file of its own.
  const status = await run("git", ["status", "--porcelain=v1", "-z", "--untracked-files=no"], { cwd, encoding: "utf8" }).catch(() => null);
  if (!status || status.status !== 0) return null;
  const fields = status.stdout.split("\0");
  const paths = new Set<string>();
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i];
    if (!entry) continue;
    if (entry[0] === "R" || entry[0] === "C") i += 1;
    paths.add(entry.slice(3));
  }
  return paths;
}

// Restores the named tracked files to HEAD, worktree and index, one at a time; returns the ones it restored.
async function restoreToHead(run: LandRun, cwd: string, files: string[]): Promise<string[]> {
  const restored: string[] = [];
  for (const file of files) {
    const done = await run("git", ["restore", "--source=HEAD", "--staged", "--worktree", "--", file], { cwd, encoding: "utf8" }).then((r) => r.status === 0, () => false);
    if (done) restored.push(file);
  }
  return restored;
}

// The push result's lines that are not git's own: what the pre-push hook printed.
function hookLines(result: RunResult): string[] {
  return [...result.stdout.split("\n"), ...result.stderr.split("\n")].map((line) => line.trim()).filter((line) => line && !GIT_LINES.test(line));
}

// The branch a push refspec names: its last non-flag argument, without the refs/heads/ prefix.
function branchOf(argv: string[]): string {
  const refspec = argv.slice(2).find((arg) => !arg.startsWith("-")) ?? "";
  return (refspec.split(":").pop() ?? "").replace(/^refs\/heads\//, "");
}

// A hook can run a test suite and print thousands of lines: the failure is a pointer, not a log, so the hook's
// output reaches the agent as the last lines within the cap, and the rest is counted, not printed.
const SAID_MAX_LINES = 20;
const SAID_MAX_CHARS = 2000;
// At most this many file names the message lists one by one; the rest are counted.
const FILES_NAMED = 20;

// The hook's own output for the message: the last lines within the cap, and how many were left out.
function saidOf(result: RunResult) {
  const said = hookLines(result);
  let kept = said.slice(-SAID_MAX_LINES);
  let leftOut = said.length - kept.length;
  // One line longer than the cap keeps its head, so the only signal a hook gave is not dropped whole.
  if (kept.length === 1 && kept[0].length > SAID_MAX_CHARS) kept = [kept[0].slice(0, SAID_MAX_CHARS)];
  while (kept.length > 1 && kept.reduce((sum, line) => sum + line.length + 3, 0) > SAID_MAX_CHARS) {
    kept = kept.slice(1);
    leftOut += 1;
  }
  return { lines: kept, leftOut };
}

// Up to FILES_NAMED names as code spans, then how many more the message does not name.
function named(files: string[]): string {
  const shown = files.slice(0, FILES_NAMED).map((file) => `\`${file}\``);
  const rest = files.length - shown.length;
  return shown.join(", ") + (rest > 0 ? ` and ${rest} more` : "");
}

// Why the push failed when a hook dirtied the worktree: the files it changed, what it printed, and what to do about it.
function hookRefusal(branch: string, changed: string[], dirty: string[], result: RunResult): string {
  const { lines: said, leftOut } = saidOf(result);
  const detail = [
    `a pre-push hook changed ${named(changed)} and refused the push`,
    said.length ? `the hook said: ${said.map((line) => `"${line}"`).join("; ")}` : "",
    leftOut > 0 ? `${leftOut} more line${leftOut === 1 ? "" : "s"} of its output left out` : "",
    dirty.length ? `still dirty, not restored: ${named(dirty)}` : "its edits were restored in the worktree; make the same change and commit it",
    /\(fetch first\)|non-fast-forward/.test(result.stderr) ? "origin also has commits this branch lacks (non-fast-forward): fetch and rebase" : "",
  ];
  return `git push ${branch} failed: ${detail.filter(Boolean).join("; ")}`;
}

/**
 * The land path's run, guarded: a git push in cwd is bracketed by a snapshot of the dirty tracked files, and when it
 * fails with files newly dirty, exactly those are restored to HEAD and the failure names the hook and its files.
 * Every other call passes through, and so does a push that fails without new dirt, for the caller to report as before.
 */
export function guardRun(run: LandRun, cwd: string): LandRun {
  return async (file, argv, options) => {
    if (file !== "git" || argv[0] !== "push" || options?.cwd !== cwd) return run(file, argv, options);
    const before = await dirtyTracked(run, cwd);
    const result = await run(file, argv, options);
    if (result.status === 0 || !before) return result;
    const after = await dirtyTracked(run, cwd);
    if (!after) return result;
    const changed = [...after].filter((path) => !before.has(path));
    if (!changed.length) return result;
    const restored = await restoreToHead(run, cwd, changed);
    if (!restored.length) return result;
    // Whatever the restore could not return is named as still dirty, so the agent knows what to clean by hand.
    const dirty = changed.filter((path) => !restored.includes(path));
    throw new Error(hookRefusal(branchOf(argv), changed, dirty, result));
  };
}
