// The branch and head commit a session's checkout is on, read from git's files so a snapshot never spawns git.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export type Checkout = { branch?: string; head: string; detached?: true };

const TTL_MS = 5_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; value: Checkout | null }>();
const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

// The worktree's own git dir (HEAD lives there) and the common dir (refs and packed-refs live there).
function gitDirs(cwd: string): { own: string; common: string } | null {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, ".git");
    try {
      if (statSync(dotGit).isDirectory()) return { own: dotGit, common: dotGit };
      const gitdir = /^gitdir: (.+)$/m.exec(read(dotGit))?.[1]?.trim();
      if (!gitdir) return null;
      const own = path.resolve(dir, gitdir);
      const common = read(path.join(own, "commondir")).trim();
      return { own, common: common ? path.resolve(own, common) : own };
    } catch { /* not here */ }
    if (path.dirname(dir) === dir) return null;
  }
}

function refSha(common: string, ref: string): string {
  const loose = read(path.join(common, ref)).trim();
  if (SHA.test(loose)) return loose;
  for (const line of read(path.join(common, "packed-refs")).split("\n")) {
    const [sha, name] = line.split(" ");
    if (name === ref && SHA.test(sha)) return sha;
  }
  return "";
}

/** Branch and head sha of the checkout holding cwd; null outside a git checkout. Cached per cwd for 5 s. */
export function checkoutOf(cwd: string, now = Date.now()): Checkout | null {
  const hit = cache.get(cwd);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const value = readCheckout(cwd);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(cwd, { at: now, value });
  return value;
}

function readCheckout(cwd: string): Checkout | null {
  const root = path.resolve(cwd);
  try {
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }
  const dirs = gitDirs(root);
  if (!dirs) return null;
  const head = read(path.join(dirs.own, "HEAD")).trim();
  if (SHA.test(head)) return { head, detached: true };
  const ref = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1];
  if (!ref) return null;
  // An unborn branch has no commit yet: the branch still names the checkout.
  return { branch: ref.slice("refs/heads/".length), head: refSha(dirs.common, ref) };
}
