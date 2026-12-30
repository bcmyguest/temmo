import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";

/** One merged pull request the checkout's own git log names: the deploy timer's fetch of origin/main is the source, so no GitHub call. */
export type MergedPr = { title: string; commit: string; at: number; number: string; url?: string };

const options = { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] } satisfies ExecFileSyncOptionsWithStringEncoding;
// A failed read waits this long before retrying, so a Home snapshot never spawns git in a loop on a broken checkout.
const RETRY_MS = 2000;
const URL_TTL_MS = 300_000;
const LOG_MAX = 50;
const PR_TAIL = /\(#(\d+)\)$/;

type LogState = { sha?: string; at: number; rows: MergedPr[] };
const checkouts = new Map<string, LogState>();
const origins = new Map<string, { at: number; base?: string }>();

/**
 * The PR base URL of a github.com remote in https or ssh form, else undefined. The URL's user info (which may hold a
 * token) is outside the match and never reaches a row.
 */
function prBase(url: string): string | undefined {
  const match = /^https:\/\/(?:[^/@\s]+@)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)
    || /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return match ? `https://github.com/${match[1]}/pull/` : undefined;
}

function originBase(root: string, now: number): string | undefined {
  const previous = origins.get(root);
  if (previous && now - previous.at < URL_TTL_MS) return previous.base;
  let base: string | undefined;
  try { base = prBase(execFileSync("git", ["config", "--get", "remote.origin.url"], { ...options, cwd: root }).trim()); } catch { /* no remote rows without a link */ }
  origins.set(root, { at: now, base });
  if (origins.size >= 32) origins.clear();
  return base;
}

/** The first-parent commits of origin/main naming a pull request, newest first, cached by the sha of origin/main. */
function logState(root: string): MergedPr[] {
  const now = Date.now();
  const previous = checkouts.get(root);
  if (previous && now - previous.at < RETRY_MS && !previous.sha) return previous.rows;
  let sha: string;
  try { sha = execFileSync("git", ["rev-parse", "refs/remotes/origin/main"], { ...options, cwd: root }).trim(); } catch {
    // No origin/main (or a git failure): row nothing and retry after the window, so the snapshot stays short.
    checkouts.set(root, { at: now, rows: [] });
    return [];
  }
  if (previous?.sha === sha) return previous.rows;
  let text: string;
  try {
    text = execFileSync("git", ["log", "--first-parent", "-n", String(LOG_MAX), "--format=%H%x1f%ct%x1f%s", "refs/remotes/origin/main"], { ...options, cwd: root });
  } catch {
    // The failed read keeps the sha out of the cache: it retries after the window instead of caching emptiness
    // until origin/main moves.
    checkouts.set(root, { at: now, rows: [] });
    return [];
  }
  const base = originBase(root, now);
  const rows = text.split("\n").flatMap(line => {
    const [commit, seconds, subject = ""] = line.split("\x1f");
    const number = PR_TAIL.exec(subject);
    if (!commit || !number || subject.startsWith("chore(release)")) return [];
    return [{ title: subject.replace(PR_TAIL, "").trim(), commit, at: Number(seconds) * 1000, number: number[1],
      ...(base ? { url: `${base}${number[1]}` } : {}) }];
  });
  checkouts.set(root, { sha, at: now, rows });
  if (checkouts.size >= 32) checkouts.clear();
  return rows;
}

/** The merged pull requests of one checkout newer than `since`, newest first. */
export function mergedPrs(root: string | undefined, since: number): MergedPr[] {
  if (!root) return [];
  return logState(root).filter(row => row.at > since);
}
