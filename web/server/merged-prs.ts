import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** One merged pull request the checkout's own git log names: the deploy timer's fetch of origin/main is the source, so no GitHub call. */
export type MergedPr = { title: string; commit: string; at: number; number: string; url?: string };
/** The merged pull requests of one checkout newer than `since`, from the cache; a read never spawns git. */
export type MergedReader = (root: string | undefined, since: number) => MergedPr[];

const runFile = promisify(execFile);
const GIT_CONCURRENCY = 2;
const GIT_TIMEOUT_MS = 2000;
// A checkout is checked at most this often, so Home's snapshots never spawn git in a loop.
const CHECK_MS = 5000;
const URL_TTL_MS = 300_000;
const LOG_MAX = 50;
const CACHE_MAX = 64;
const PR_TAIL = /\(#(\d+)\)$/;

type Checkout = { sha?: string; checkedAt: number; rows: MergedPr[] };

/**
 * The PR base URL of a github.com remote in https or ssh form, else undefined. The URL's user info (which may hold a
 * token) is outside the match and never reaches a row.
 */
function prBase(url: string): string | undefined {
  const match = /^https:\/\/(?:[^/@\s]+@)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)
    || /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return match ? `https://github.com/${match[1]}/pull/` : undefined;
}

/** Sets a cache entry as the newest, and drops the oldest entry once the cache holds over CACHE_MAX. */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_MAX) map.delete(map.keys().next().value as string);
}

/** The merged pull request rows of `git log` output lines: subject, commit, committer seconds. */
function parseLog(text: string, base: string | undefined): MergedPr[] {
  return text.split("\n").flatMap(line => {
    const [commit, seconds, subject = ""] = line.split("\x1f");
    const number = PR_TAIL.exec(subject);
    if (!commit || !number || subject.startsWith("chore(release)")) return [];
    return [{ title: subject.replace(PR_TAIL, "").trim(), commit, at: Number(seconds) * 1000, number: number[1],
      ...(base ? { url: `${base}${number[1]}` } : {}) }];
  });
}

/**
 * Merged pull requests from each checkout's origin/main log, cached per checkout. `rows` reads the cache and starts
 * `refresh` in the background; `refresh` runs git and calls `broadcast` only when a checkout's rows change.
 */
export function createMergedPrs({ broadcast }: { broadcast: () => void }) {
  const checkouts = new Map<string, Checkout>();
  const origins = new Map<string, { at: number; base?: string }>();
  const inFlight = new Map<string, Promise<void>>();
  const queue: Array<() => void> = [];
  let running = 0;

  // One git process at a time per slot, GIT_CONCURRENCY in all; a finished process hands its slot to the next waiter.
  async function git(cwd: string, args: string[]): Promise<string> {
    if (running < GIT_CONCURRENCY) running++;
    else await new Promise<void>(granted => queue.push(granted));
    try {
      const { stdout } = await runFile("git", args, { cwd, timeout: GIT_TIMEOUT_MS });
      return stdout;
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  async function originBase(root: string, now: number): Promise<string | undefined> {
    const previous = origins.get(root);
    if (previous && now - previous.at < URL_TTL_MS) return previous.base;
    let base: string | undefined;
    try { base = prBase((await git(root, ["config", "--get", "remote.origin.url"])).trim()); } catch { /* no remote rows without a link */ }
    remember(origins, root, { at: now, base });
    return base;
  }

  async function check(root: string): Promise<void> {
    const now = Date.now();
    const previous = checkouts.get(root);
    if (previous && now - previous.checkedAt < CHECK_MS) return;
    // A failed read keeps the last good rows and never stores a new sha; the window retries it.
    const keep = () => remember(checkouts, root, { sha: previous?.sha, checkedAt: now, rows: previous?.rows ?? [] });
    let sha: string;
    try { sha = (await git(root, ["rev-parse", "refs/remotes/origin/main"])).trim(); } catch { keep(); return; }
    if (previous?.sha === sha) {
      remember(checkouts, root, { ...previous, checkedAt: now });
      return;
    }
    let text: string;
    try {
      text = await git(root, ["log", "--first-parent", "-n", String(LOG_MAX), "--format=%H%x1f%ct%x1f%s", "refs/remotes/origin/main"]);
    } catch { keep(); return; }
    const rows = parseLog(text, await originBase(root, now));
    remember(checkouts, root, { sha, checkedAt: now, rows });
    if (JSON.stringify(rows) !== JSON.stringify(previous?.rows ?? [])) broadcast();
  }

  /** One refresh per checkout at a time: a second call while one runs returns the same promise. Never rejects. */
  function refresh(root: string): Promise<void> {
    const pending = inFlight.get(root);
    if (pending) return pending;
    const run = check(root).catch(() => {}).finally(() => inFlight.delete(root));
    inFlight.set(root, run);
    return run;
  }

  const rows: MergedReader = (root, since) => {
    if (!root) return [];
    // Deferred, so this call itself never spawns git; the refresh still runs in the background.
    setImmediate(() => void refresh(root));
    return (checkouts.get(root)?.rows ?? []).filter(row => row.at > since);
  };

  return { rows, refresh };
}
