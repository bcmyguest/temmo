// Thread diffs cached on the worktree's own change, so opening the Diff tab again, or a second viewer, costs no git spawn.
// The key is the worktree's HEAD commit and index mtime, read from files, plus the browser's activity revision: a session's
// uncommitted edits move neither, so the revision (web/lib/diff-revision.js) names the newest file-changing tool call it saw.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { PLAIN_DIFF, gitRunner, parseWorktreeList, refInputError, untrackedDiff } from "../../lib/sessions/git-refs.ts";
import type { TurnCaveat, TurnRow } from "../../lib/turn-rows.ts";
import { overlaps, readTurns, snapshotTree, turnStore, turnsFile, type TurnRecord, type TurnScope, type TurnSnapshot } from "../../lib/turn-snapshots.ts";

const SHA = /^[0-9a-f]{40,64}$/;
const CACHE_MAX = 32;
// HEAD moves that bring in no commit but the one just made (git reflog).
const OWN_COMMIT = /^commit(?: \((?:initial|amend)\))?: /;
const REFLOG_MAX = 1000;
const GONE = "This turn's snapshot is no longer available. The whole branch still shows its changes.";
const THREAD_BASES = ["origin/HEAD", "main"];
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
const UNTRACKED_FILE_BYTES = 512 * 1024;
const runFile = promisify(execFile);

export type ThreadDiff = { text: string; head: string; base: string; at: number; caveats?: TurnCaveat[] };

// The git directory of a checkout or linked worktree, whose .git is a "gitdir: <path>" file.
async function gitDir(tree: string): Promise<string> {
  const dot = join(tree, ".git");
  const info = await stat(dot);
  if (info.isDirectory()) return dot;
  const pointer = /^gitdir: (.+)$/m.exec(await readFile(dot, "utf8"))?.[1]?.trim() || "";
  if (!pointer) throw new Error("no gitdir");
  return isAbsolute(pointer) ? pointer : join(tree, pointer);
}

async function refSha(dir: string, common: string, ref: string): Promise<string> {
  for (const base of [dir, common]) {
    const loose = (await readFile(join(base, ref), "utf8").catch(() => "")).trim();
    if (SHA.test(loose)) return loose;
  }
  const packed = await readFile(join(common, "packed-refs"), "utf8").catch(() => "");
  const line = packed.split("\n").find(row => row.endsWith(" " + ref));
  const sha = line?.split(" ")[0] || "";
  if (!SHA.test(sha)) throw new Error("unresolved ref");
  return sha;
}

/** The worktree's HEAD commit and index mtime, from files alone; null when they cannot be read (no cache then). */
export async function worktreeStamp(tree: string): Promise<{ head: string; stamp: string } | null> {
  try {
    const dir = await gitDir(tree);
    const commonFile = (await readFile(join(dir, "commondir"), "utf8").catch(() => "")).trim();
    const common = commonFile ? (isAbsolute(commonFile) ? commonFile : join(dir, commonFile)) : dir;
    const head = (await readFile(join(dir, "HEAD"), "utf8")).trim();
    const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
    const sha = ref ? await refSha(dir, common, ref) : head;
    if (!SHA.test(sha)) return null;
    const index = await stat(join(dir, "index")).then(info => String(info.mtimeMs)).catch(() => "none");
    return { head: sha, stamp: sha + ":" + index };
  } catch {
    return null;
  }
}

/** Least-recently-used diffs by worktree, stamp and revision; concurrent requests for one key share one computation. */
export function createDiffCache(max = CACHE_MAX) {
  const entries = new Map<string, Promise<ThreadDiff>>();
  return {
    /** fresh recomputes and replaces the entry, for a viewer's explicit Refresh. */
    async get(key: string | null, compute: () => Promise<ThreadDiff>, fresh = false): Promise<{ diff: ThreadDiff; cached: boolean }> {
      if (key === null) return { diff: await compute(), cached: false };
      const held = fresh ? undefined : entries.get(key);
      if (held) {
        entries.delete(key);
        entries.set(key, held);
        return { diff: await held, cached: true };
      }
      const pending = compute();
      entries.set(key, pending);
      pending.catch(() => { if (entries.get(key) === pending) entries.delete(key); });
      while (entries.size > max) entries.delete(entries.keys().next().value as string);
      return { diff: await pending, cached: false };
    },
    get size() { return entries.size; },
  };
}

/** The cache key for one request; null skips the cache when the git files could not be read. */
export function diffKey(tree: string, stamp: string | null | undefined, revision: string): string | null {
  return stamp ? [tree, stamp, revision.slice(0, 200)].join("\0") : null;
}

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

async function requireWorktree(run: ReturnType<typeof gitRunner>, root: string, tree: string) {
  const listed = parseWorktreeList((await run(["worktree", "list", "--porcelain"], root)).stdout).map(row => row.path);
  if (!listed.includes(tree)) fail(409, "The thread's worktree is not part of the project checkout");
}

/** Worktree vs merge-base, uncommitted edits and untracked files included. The worktree must be listed for root. */
export async function readThreadDiff({ gitFile, env, root, tree, baseRef, head }: {
  gitFile: string; env: NodeJS.ProcessEnv; root: string; tree: string; baseRef?: string; head: string;
}): Promise<ThreadDiff> {
  const run = gitRunner(gitFile, env);
  await requireWorktree(run, root, tree);
  let base = "", resolved = "";
  for (const ref of [baseRef, ...THREAD_BASES]) {
    if (!ref || refInputError(ref, "base")) continue;
    const merged = await run(["merge-base", "--end-of-options", ref, "HEAD"], tree);
    if (merged.code === 0 && merged.stdout.trim()) { base = merged.stdout.trim(); resolved = ref; break; }
  }
  if (!base) fail(409, "No base ref resolves for this thread");
  const { stdout } = await runFile(gitFile, ["diff", ...PLAIN_DIFF, base, "--"],
    { cwd: tree, env, timeout: 10_000, maxBuffer: DIFF_MAX_BYTES }).catch(() => fail(422, "The thread diff is unavailable or larger than 4 MiB"));
  const added = await untrackedDiff(gitFile, tree, env, { fileBytes: UNTRACKED_FILE_BYTES, totalBytes: DIFF_MAX_BYTES - Buffer.byteLength(stdout) });
  return { text: stdout + added, head, base: resolved, at: Date.now() };
}

/** A session's recorded turns, newest first. */
export function turnRows(turns: TurnRecord[]): TurnRow[] {
  return turns.map((turn, index): TurnRow => {
    const row = { id: turn.id, at: turn.at, prompt: turn.prompt };
    if (turn.missing || !turn.start) return { ...row, state: "unrecorded", reason: turn.missing || "its start was not recorded" };
    if (turn.end) return { ...row, endAt: turn.end.at, state: "ended" };
    return index === turns.length - 1 ? { ...row, state: "open" } : { ...row, state: "unrecorded", reason: "it was cut off before it ended" };
  }).reverse();
}

// Other sessions' turns that can overlap this one: a file untouched since the turn began holds none.
async function otherSessions(scope: TurnScope, address: string, since: number): Promise<TurnRecord[][]> {
  const own = turnsFile(scope, address);
  const dir = join(own, "..");
  const files = (await readdir(dir).catch(() => [])).filter(name => name.endsWith(".json") && name !== basename(own));
  const recent = await Promise.all(files.map(async name => ((await stat(join(dir, name)).catch(() => null))?.mtimeMs ?? 0) >= since ? readTurns(scope, name.slice(0, -5)) : []));
  return recent.filter(turns => turns.length);
}

/** One turn's changes: its start snapshot against its end, or against the worktree now while the turn is open. */
export async function readTurnDiff({ gitFile, env, root, tree, baseRef, scope, address, turn }: {
  gitFile: string; env: NodeJS.ProcessEnv; root: string; tree: string; baseRef?: string; scope: TurnScope; address: string; turn: TurnRecord & { start: TurnSnapshot };
}): Promise<ThreadDiff> {
  const run = gitRunner(gitFile, env);
  await requireWorktree(run, root, turn.root);
  const store = turnStore(scope, address, turn);
  // An open turn's end is read now, into a directory that goes with this request.
  const scratch = turn.end || !store ? "" : await mkdtemp(join(tmpdir(), "temmo-turn-"));
  try {
    const { start } = turn;
    const end = turn.end ?? (store ? await snapshotTree(turn.root, env, scratch, { also: [store] }).catch(error => fail(422, `The worktree could not be read: ${error.message}`)) : start);
    const storeEnv = { ...env, GIT_OBJECT_DIRECTORY: scratch || store };
    const read = gitRunner(gitFile, storeEnv);
    for (const { tree: sha } of [start, end]) {
      if (!store || (await read(["cat-file", "-e", `${sha}^{tree}`], turn.root)).code !== 0) fail(410, GONE);
    }
    // A file too large to record at either end would read as added or deleted.
    const skipped = [...new Set([...(start.skipped ?? []), ...(end.skipped ?? [])])];
    // git exits with a code when an object is missing: the repository dropped commits the snapshot was built on.
    const { stdout: text } = await runFile(gitFile, ["diff", ...PLAIN_DIFF, start.tree, end.tree, "--", ".", ...skipped.map(name => `:(exclude,literal)${name}`)],
      { cwd: turn.root, env: storeEnv, timeout: 10_000, killSignal: "SIGKILL", maxBuffer: DIFF_MAX_BYTES })
      .catch(error => (typeof error.code === "number" ? fail(410, GONE) : fail(422, "The turn's diff is unavailable or larger than 4 MiB")));
    const caveats: TurnCaveat[] = [];
    if (start.head !== end.head && await branchMoved(run, turn.root, [baseRef, ...THREAD_BASES], start.head, end)) caveats.push("moved");
    if (overlaps(turn, await otherSessions(scope, address, turn.at))) caveats.push("shared");
    if (skipped.length) caveats.push("skipped");
    if (turn.root !== tree) caveats.push("elsewhere");
    if (start.nested || end.nested || (await read(["cat-file", "-e", `${end.tree}:.gitmodules`], turn.root)).code === 0) caveats.push("submodules");
    return { text, head: end.head, base: "", at: end.at, caveats };
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

// True when the worktree's reflog shows that HEAD went from start to end by plain commits alone.
async function onlyCommitted(run: ReturnType<typeof gitRunner>, cwd: string, start: string, end: TurnSnapshot): Promise<boolean> {
  const { stdout } = await run(["log", "-g", "-n", String(REFLOG_MAX), "--no-show-signature", "--no-color", "--date=unix", "--format=%H %gd %gs", "HEAD"], cwd);
  const moves = stdout.split("\n").map(line => /^([0-9a-f]+) HEAD@\{(\d+)\} (.*)$/.exec(line)).filter(move => move !== null)
    .filter(([, , at]) => Number(at) * 1000 <= end.at);
  const last = moves.findIndex(([, sha]) => sha === end.head);
  const first = moves.findIndex(([, sha], index) => index > last && sha === start);
  return last >= 0 && first > last && moves.slice(last, first).every(([, , , action]) => OWN_COMMIT.test(action));
}

// True when commits the turn did not write may have come in: HEAD moved by more than commits, and either the start is no
// ancestor of the end (rebase, reset, checkout) or the branch now forks from its base at another commit (merge, pull).
async function branchMoved(run: ReturnType<typeof gitRunner>, cwd: string, bases: (string | undefined)[], start: string, end: TurnSnapshot): Promise<boolean> {
  if (await onlyCommitted(run, cwd, start, end)) return false;
  if ((await run(["merge-base", "--is-ancestor", start, end.head], cwd)).code !== 0) return true;
  for (const ref of bases) {
    if (!ref || refInputError(ref, "base")) continue;
    const [before, after] = await Promise.all([start, end.head].map(head => run(["merge-base", "--end-of-options", ref, head], cwd)));
    if (before.code === 0 && after.code === 0) return before.stdout !== after.stdout;
  }
  return false;
}
