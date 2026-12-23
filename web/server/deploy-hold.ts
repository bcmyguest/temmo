// Updates paused: the deploy link points at a tree other than the host checkout, so auto deploy ships nothing.
// Auto deploy's own fetch stops during a hold, so refresh() fetches main here to keep the count true.
import { hostCheckout } from "../../lib/config.ts";
import { heldTree } from "../../lib/deploy-tree.ts";
import { deployPlace, readLastDeploy } from "../../lib/land.ts";
import { gitRunner } from "../../lib/sessions/git-refs.ts";
import type { DeployHold } from "../lib/deploy-hold.ts";

type Counted = { tree: string; at: number; subject?: string; behind?: number };

const FETCH_EVERY_MS = 5 * 60_000;
const MAIN = "refs/remotes/origin/main";

/** view() is what a snapshot shows, from memory; refresh() recounts in the background and resolves true when the count changed. */
export function deployHold(env: NodeJS.ProcessEnv, { now = Date.now }: { now?: () => number } = {}) {
  const host = hostCheckout(env);
  const git = gitRunner("git", { ...env, GIT_TERMINAL_PROMPT: "0" });
  let counted: Counted | null = null;

  const held = (): string | null => {
    try { return heldTree(env, host); } catch { return null; }
  };
  const record = (tree: string): { ref?: string; sha?: string; subject?: string } => {
    const last = readLastDeploy(env);
    return last?.tree === tree ? last : {};
  };

  async function count(tree: string): Promise<{ subject?: string; behind?: number }> {
    await git(["fetch", "--quiet", "--no-write-fetch-head", "origin", `+refs/heads/main:${MAIN}`], host);
    const sha = record(tree).sha || (await git(["rev-parse", "--verify", "HEAD"], tree)).stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) return {};
    // A deploy from before the record kept the message still gets one.
    const subject = (await git(["log", "-1", "--format=%s", sha], tree)).stdout.trim();
    const behind = await git(["rev-list", "--count", `${sha}..${MAIN}`], host);
    return { ...(subject ? { subject } : {}), ...(behind.code === 0 ? { behind: Number(behind.stdout.trim()) } : {}) };
  }

  return {
    view(): DeployHold | undefined {
      const tree = held();
      if (!tree) return undefined;
      const known = counted?.tree === tree ? counted : undefined;
      const { ref = tree, sha, subject = known?.subject } = record(tree);
      return { place: deployPlace({ ref, sha }), ...(subject ? { subject } : {}), ...(known?.behind === undefined ? {} : { behind: known.behind }) };
    },
    async refresh(): Promise<boolean> {
      const tree = held();
      if (!tree) { counted = null; return false; }
      const before = counted?.tree === tree ? counted : null;
      if (before && now() - before.at < FETCH_EVERY_MS) return false;
      // Stamped before git runs, so the once-a-second caller starts one count at a time.
      counted = { ...before, tree, at: now() };
      const next = await count(tree);
      if (counted?.tree === tree) counted = { tree, at: counted.at, ...next };
      return next.behind !== before?.behind || next.subject !== before?.subject;
    },
  };
}
