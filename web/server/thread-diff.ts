// Thread diffs cached on the worktree's own change, so opening the Diff tab again, or a second viewer, costs no git spawn.
// The key is the worktree's HEAD commit and index mtime, read from files, plus the browser's activity revision: a session's
// uncommitted edits move neither, so the revision (web/lib/diff-revision.js) names the newest file-changing tool call it saw.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { gitRunner, parseWorktreeList, refInputError, untrackedDiff } from "../../lib/sessions/git-refs.ts";

const SHA = /^[0-9a-f]{40,64}$/;
const CACHE_MAX = 32;
const THREAD_BASES = ["origin/HEAD", "main"];
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
const UNTRACKED_FILE_BYTES = 512 * 1024;
const runFile = promisify(execFile);

export type ThreadDiff = { text: string; head: string; base: string; at: number };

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

/** Worktree vs merge-base, uncommitted edits and untracked files included. The worktree must be listed for root. */
export async function readThreadDiff({ gitFile, env, root, tree, baseRef, head }: {
  gitFile: string; env: NodeJS.ProcessEnv; root: string; tree: string; baseRef?: string; head: string;
}): Promise<ThreadDiff> {
  const run = gitRunner(gitFile, env);
  const listed = parseWorktreeList((await run(["worktree", "list", "--porcelain"], root)).stdout).map(row => row.path);
  if (!listed.includes(tree)) fail(409, "The thread's worktree is not part of the project checkout");
  let base = "", resolved = "";
  for (const ref of [baseRef, ...THREAD_BASES]) {
    if (!ref || refInputError(ref, "base")) continue;
    const merged = await run(["merge-base", "--end-of-options", ref, "HEAD"], tree);
    if (merged.code === 0 && merged.stdout.trim()) { base = merged.stdout.trim(); resolved = ref; break; }
  }
  if (!base) fail(409, "No base ref resolves for this thread");
  const { stdout } = await runFile(gitFile, ["diff", "--no-ext-diff", "--no-textconv", base, "--"],
    { cwd: tree, env, timeout: 10_000, maxBuffer: DIFF_MAX_BYTES }).catch(() => fail(422, "The thread diff is unavailable or larger than 4 MiB"));
  const added = await untrackedDiff(gitFile, tree, env, { fileBytes: UNTRACKED_FILE_BYTES, totalBytes: DIFF_MAX_BYTES - Buffer.byteLength(stdout) });
  return { text: stdout + added, head, base: resolved, at: Date.now() };
}
