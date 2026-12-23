/**
 * What the worktree looked like when each agent turn began and ended, so the Diff tab can show one turn's changes.
 * A snapshot is a git tree written through a scratch index: commits, uncommitted edits and untracked files alike, with
 * the checkout's index, branch and refs untouched. Its new objects go to a directory of the turn's own under the state
 * directory, with the repository's as an alternate: an untracked .env never enters the repository, and leaves
 * the disk with the turn's record or after two weeks.
 * The runner records owned sessions, the hooks record the rest; a turn that could not be recorded keeps the reason.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { listProjects } from "./config.ts";
import { readJson, updateJson, writeJson } from "./store.ts";

/** nested: the worktree held another repository, whose files git does not list. */
export type TurnSnapshot = { tree: string; head: string; at: number; skipped?: string[]; nested?: boolean };
/** store: the directory of the turn's git objects (turnStore). key: the runner's name for the turn, so a restart does not begin it twice. */
export type TurnRecord = { id: string; at: number; prompt: string; root: string; store?: string; key?: string; start?: TurnSnapshot; end?: TurnSnapshot; missing?: string };
export type TurnScope = { stateDir: string; project: string };

const ADDRESS = /^[a-z0-9-]{1,24}#[a-f0-9]{16}$/;
const TURNS_KEPT = 50;
const SNAPSHOT_KEPT_MS = 14 * 86_400_000;
const PROMPT_CHARS = 120;
const FILE_BYTES = 512 * 1024;
const UNTRACKED_MAX = 1000;
// Changed and untracked files together, before compression.
const CHANGED_BYTES = 32 * 1024 * 1024;
// On disk, for every project's snapshots together.
const SNAPSHOTS_BYTES = 1024 ** 3;
// Deleting stops below the limit, so the next turn's end does not count everything again.
const TRIM_TO = 0.9;
const COUNT_EVERY_MS = 3_600_000;
// A snapshot with no record this young may be one being taken.
const ORPHAN_MS = 60_000;
const SNAPSHOT_MS = 3000;
// Two registrations of one Stop hook end the same turn; a later Stop ends another.
const SAME_STOP_MS = 10_000;
// Two registrations of one prompt hook run side by side.
const SAME_PROMPT_MS = 2000;
const DISK_FULL = "the disk is full";
// The checkout's hooks and file watcher must not run for a scratch index.
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.safecrlf=false"];
const REPO_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

/** The session's turn records, one file per session; throws on anything that is not a session address. */
export function turnsFile({ stateDir, project }: TurnScope, address: string): string {
  if (!ADDRESS.test(address)) throw new Error("Invalid session address");
  return path.join(stateDir, project, "turns", `${address}.json`);
}

/** Recorded turns, oldest first. */
export function readTurns(scope: TurnScope, address: string): TurnRecord[] {
  return readJson<TurnRecord[]>(turnsFile(scope, address)) ?? [];
}

/** Where a turn's git objects are kept, "" for a record without any. */
export function turnStore(scope: TurnScope, address: string, { store }: TurnRecord): string {
  return store ? path.join(turnsFile(scope, address).slice(0, -".json".length), store) : "";
}

// The git directory shared by a checkout's worktrees, or "" outside a repository.
function commonDir(cwd: string): string {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dot = path.join(dir, ".git");
    if (existsSync(dot)) {
      if (statSync(dot).isDirectory()) return realpathSync(dot);
      const own = path.resolve(dir, readFileSync(dot, "utf8").replace(/^gitdir: /, "").trim());
      const shared = path.join(own, "commondir");
      return realpathSync(existsSync(shared) ? path.resolve(own, readFileSync(shared, "utf8").trim()) : own);
    }
    if (dir === path.dirname(dir)) return "";
  }
}

/** True when the Diff tab can show a turn made in cwd: it reads only worktrees of the project's registered checkout. */
export function showsTurns(project: string, cwd: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const root = listProjects(env).find(item => item.project === project)?.root;
    const own = root && cwd ? commonDir(cwd) : "";
    return own !== "" && own === commonDir(root);
  } catch {
    return false;
  }
}

// git rereads files changed in or after the index's own second, so the copy keeps that second or it would miss such an edit.
async function copyIndex(from: string, to: string): Promise<void> {
  const second = Math.floor((await stat(from)).mtimeMs / 1000);
  await copyFile(from, to);
  await utimes(to, second, second);
}

/** The worktree at cwd as a git tree whose new objects go to `objects`, an existing directory; also: object directories it may build on. Throws with a reason the operator can read. */
export async function snapshotTree(cwd: string, env: NodeJS.ProcessEnv, objects: string, { also = [], cancel, timeoutMs = SNAPSHOT_MS }: { also?: string[]; cancel?: AbortSignal; timeoutMs?: number } = {}): Promise<TurnSnapshot & { root: string }> {
  const at = Date.now();
  // Beside the objects, so what a killed process leaves goes with its snapshot in the sweep.
  const scratch = await mkdtemp(path.join(objects, "index-"));
  const index = path.join(scratch, "index");
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(cancel ? [cancel] : [])]);
  const gitEnv: NodeJS.ProcessEnv = { ...env };
  for (const name of REPO_ENV) delete gitEnv[name];
  gitEnv.LC_ALL = "C";
  const git = (args: string[], dir: string, input?: string) => new Promise<string>((done, fail) => {
    const child = execFile("git", [...QUIET, ...args], { cwd: dir, env: gitEnv, signal, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) return done(stdout);
        fail(new Error(cancel?.aborted ? "the turn was stopped before its start was recorded" : signal.aborted ? "reading the worktree took too long" : /No space left/.test(stderr) ? DISK_FULL : `git could not read the worktree (git ${args[0]} failed)`));
      });
    // The abort itself sends SIGTERM, which a git can ignore.
    signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
  try {
    const [root, gitDir, shared] = (await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-path", "objects"], cwd)).trim().split("\n");
    const head = (await git(["rev-parse", "--verify", "HEAD"], root).catch(error => { throw signal.aborted ? error : new Error("the repository has no commits yet"); })).trim();
    await mkdir(path.join(objects, "info"), { mode: 0o700 }).catch(error => { if (error.code !== "EEXIST") throw error; });
    await writeFile(path.join(objects, "info", "alternates"), [...also, shared, ""].join("\n"));
    Object.assign(gitEnv, { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects });
    // The copy keeps git's stat cache, so only changed files are read again.
    await copyIndex(path.join(gitDir, "index"), index).catch(() => git(["read-tree", "HEAD"], root));
    const listed = (await git(["ls-files", "-z", "--others", "--exclude-standard"], root)).split("\0").filter(Boolean);
    const names = listed.filter(name => !name.endsWith("/"));
    if (names.length > UNTRACKED_MAX) throw new Error(`the worktree holds more than ${UNTRACKED_MAX.toLocaleString("en")} untracked files, too many to record; commit or ignore them to see later turns`);
    const keep: string[] = [];
    const skipped: string[] = [];
    let untracked = 0;
    for (const name of names) {
      const info = await lstat(path.join(root, name)).catch(() => null);
      if (!info || !(info.isFile() || info.isSymbolicLink())) continue;
      (info.size > FILE_BYTES ? skipped : keep).push(name);
      if (info.size <= FILE_BYTES) untracked += info.size;
    }
    const tracked = async () => {
      const changed = (await git(["diff-files", "--name-only", "-z", "--ignore-submodules=all"], root)).split("\0").filter(Boolean);
      const sizes = await Promise.all(changed.map(async name => (await lstat(path.join(root, name)).catch(() => null))?.size ?? 0));
      return sizes.reduce((sum, size) => sum + size, 0);
    };
    if (untracked + await tracked() > CHANGED_BYTES) {
      // Drops the files git listed for a new time alone.
      await git(["update-index", "-q", "--refresh"], root);
      if (untracked + await tracked() > CHANGED_BYTES) throw new Error(`the changed and untracked files add up to more than ${CHANGED_BYTES / 1024 ** 2} MiB, too much to record; commit or ignore them to see later turns`);
    }
    await git(["add", "-u"], root);
    if (keep.length) await git(["update-index", "--add", "-z", "--stdin"], root, keep.join("\0") + "\0");
    const tree = (await git(["write-tree"], root)).trim();
    return { root, tree, head, at, ...(skipped.length ? { skipped } : {}), ...(names.length < listed.length ? { nested: true } : {}) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function sameTurn(last: TurnRecord, turn: TurnRecord): boolean {
  if (last.end) return false;
  return turn.key || last.key ? last.key === turn.key : last.prompt === turn.prompt && turn.at - last.at < SAME_PROMPT_MS;
}

// Adds a turn and deletes the snapshots no record names any more; a turn already begun keeps its first start.
function append(scope: TurnScope, address: string, turn: TurnRecord): void {
  let stale: TurnRecord[] = [];
  const kept = updateJson<TurnRecord[]>(turnsFile(scope, address), (turns = []) => {
    stale = [...turns, turn];
    const last = turns.at(-1);
    const again = last && turn.prompt && sameTurn(last, turn);
    if (again && last.start && !last.missing) return turns;
    const before = again ? turns.slice(0, -1) : turns;
    return [...before, { ...turn, id: String(Math.max(turn.at, Number(turns.at(-1)?.id ?? 0) + 1)) }].slice(-TURNS_KEPT);
  });
  const stores = new Set(kept.map(item => item.store));
  for (const old of stale) if (old.store && !stores.has(old.store)) rmSync(turnStore(scope, address, old), { recursive: true, force: true });
}

const reason = (error: unknown) => ((error as NodeJS.ErrnoException).code === "ENOSPC" ? DISK_FULL : (error as Error).message);

// Real directories only: the sweep deletes, so it must not follow a symlink.
const folders = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(item => item.isDirectory()).map(item => item.name);

async function diskBytes(dir: string): Promise<number> {
  const files = await readdir(dir, { recursive: true }).catch((): string[] => []);
  const sizes = await Promise.all(files.map(async file => ((await stat(path.join(dir, file)).catch(() => null))?.blocks ?? 0) * 512));
  return sizes.reduce((sum, size) => sum + size, 0);
}

/**
 * Deletes snapshots older than two weeks, then the oldest finished ones until all projects' together are under max; a
 * turn still open keeps its own. The turns stay listed. Leaves the counted total for addToTotal.
 */
export async function sweepSnapshots(stateDir: string, max = SNAPSHOTS_BYTES): Promise<void> {
  const now = Date.now();
  const kept: { dir: string; at: number; bytes: number; open: boolean }[] = [];
  for (const project of await folders(stateDir)) for (const address of (await folders(path.join(stateDir, project))).includes("turns") ? await folders(path.join(stateDir, project, "turns")) : []) {
    if (!ADDRESS.test(address)) continue;
    const folder = path.join(stateDir, project, "turns", address);
    const stores = await folders(folder);
    const turns = stores.length ? readTurns({ stateDir, project }, address) : [];
    for (const store of stores) {
      const dir = path.join(folder, store);
      const changed = (await stat(dir).catch(() => null))?.mtimeMs ?? now;
      if (now - changed > SNAPSHOT_KEPT_MS) await rm(dir, { recursive: true, force: true });
      else {
        const turn = turns.find(item => item.store === store);
        kept.push({ dir, at: turn?.end?.at ?? turn?.at ?? changed, bytes: await diskBytes(dir), open: turn ? turn === turns.at(-1) && !turn.end && !turn.missing : now - changed < ORPHAN_MS });
      }
    }
  }
  let bytes = kept.reduce((sum, item) => sum + item.bytes, 0);
  if (bytes > max) for (const old of kept.filter(item => !item.open).sort((a, b) => a.at - b.at)) {
    if (bytes <= max * TRIM_TO) break;
    await rm(old.dir, { recursive: true, force: true });
    bytes -= old.bytes;
  }
  if (existsSync(stateDir)) writeJson(totalFile(stateDir), { bytes, at: now });
}

const totalFile = (stateDir: string) => path.join(stateDir, "turn-snapshots.json");

// A running figure, so a turn's end reads one file; the snapshots are counted when it is over the limit, or an hour old.
async function addToTotal(stateDir: string, store: string): Promise<void> {
  const added = await diskBytes(store);
  if (!existsSync(store)) return;
  const total = updateJson<{ bytes: number; at: number }>(totalFile(stateDir), (last = { bytes: 0, at: 0 }) => ({ ...last, bytes: last.bytes + added }));
  if (total.bytes > SNAPSHOTS_BYTES || Date.now() - total.at > COUNT_EVERY_MS) await sweepSnapshots(stateDir);
}

/** Records a turn's start before the harness gets its prompt. cancel: ends the snapshot at once, unrecorded. unreadable: why this session's files are out of git's reach here. */
export async function beginTurn(scope: TurnScope, address: string, { cwd, prompt, env, unreadable, key, cancel, timeoutMs }: {
  cwd: string; prompt: string; env: NodeJS.ProcessEnv; unreadable?: string; key?: string; cancel?: AbortSignal; timeoutMs?: number;
}): Promise<void> {
  if (!cwd || !commonDir(cwd)) return;
  const at = Date.now();
  const turn: TurnRecord = { id: "", at, prompt: prompt.replace(/\s+/g, " ").trim().slice(0, PROMPT_CHARS), root: cwd, ...(key ? { key } : {}) };
  if (unreadable) turn.missing = unreadable;
  else {
    const store = randomUUID();
    const objects = turnStore(scope, address, { ...turn, store });
    try {
      await mkdir(objects, { recursive: true, mode: 0o700 });
      const { root, ...start } = await snapshotTree(cwd, env, objects, { cancel, timeoutMs });
      Object.assign(turn, { root, start, store });
    } catch (error) {
      turn.missing = reason(error);
      await rm(objects, { recursive: true, force: true });
    }
  }
  try {
    append(scope, address, turn);
  } catch (error) {
    if (turn.store) await rm(turnStore(scope, address, turn), { recursive: true, force: true });
    throw error;
  }
}

/**
 * Records the end of the session's newest turn. The hooks pass cwd: their Stop can end a turn no prompt began, such as
 * one a peer message woke, and that turn is listed as unrecorded. resumed: a Stop hook sent the same turn on, so its end moves.
 */
export async function endTurn(scope: TurnScope, address: string, env: NodeJS.ProcessEnv, { cwd, resumed = false }: { cwd?: string; resumed?: boolean } = {}): Promise<void> {
  const last = readTurns(scope, address).at(-1);
  const at = Date.now();
  if (!last || (last.end && !resumed)) {
    if (!cwd || !commonDir(cwd) || (last?.end && at - last.end.at < SAME_STOP_MS)) return;
    return append(scope, address, { id: "", at, prompt: "", root: cwd, missing: "no prompt marked where the turn began" });
  }
  if (!last.start || last.missing) return;
  let patch: Partial<TurnRecord>;
  try {
    const { root: _root, ...end } = await snapshotTree(last.root, env, turnStore(scope, address, last));
    patch = { end };
  } catch (error) {
    patch = { missing: existsSync(turnStore(scope, address, last)) ? reason(error) : "its start was cleaned up before it ended" };
    // First, so that on a full disk the record has room.
    await rm(turnStore(scope, address, last), { recursive: true, force: true });
  }
  // Deleted during the turn: writing now would bring the state folder back.
  if (!existsSync(turnsFile(scope, address))) return;
  try {
    updateJson<TurnRecord[]>(turnsFile(scope, address), (turns = []) => turns.map(turn => (turn.id === last.id ? { ...turn, ...patch } : turn)));
  } catch (error) {
    await rm(turnStore(scope, address, last), { recursive: true, force: true });
    throw error;
  }
  if (patch.end) await addToTotal(scope.stateDir, turnStore(scope, address, last));
}

/** True when another session's turn in the same worktree overlapped this one, so both turns' edits are in the diff. */
export function overlaps(turn: TurnRecord, sessions: TurnRecord[][], now = Date.now()): boolean {
  const until = turn.end?.at ?? now;
  return sessions.some(turns => turns.some((other, index) => {
    if (other.root !== turn.root || other.at >= until) return false;
    // A newest turn with no end may still run; an older one was cut off at a time nobody recorded, at the latest the next start.
    return (other.end?.at ?? turns[index + 1]?.at ?? now) > turn.at;
  }));
}
