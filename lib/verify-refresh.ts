// Moves approved team/* PRs whose run ended and whose recorded verify is red on an old base onto main, then re-records.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LandRun } from "./land.ts";
import { headApproval, reviewersOf, runOfBranch } from "./merge-sweep.ts";
import { verifyAt, type VerifyRecord } from "./verify-record.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON and task records
type Json = any;
type Tasks = { list(): Json[]; update(id: string, patch: Json): Promise<Json> };
type RunOf = (id: string) => Json | undefined;

const SHA = /^[0-9a-f]{40}$/;
const MAIN = "refs/remotes/origin/main";
// Approvals and restacks are recorded under the sweep's name, so headApproval follows them.
const SWEEP = "merge-sweep";

export type RefreshOptions = {
  cwd: string; run: LandRun; tasks: Tasks; runOf: RunOf;
  /** Whether the run a branch names is still running; its sessions own their PR. */
  live: (runId: string) => boolean;
  log?: (line: string) => void;
  verify?: (url: string, cwd: string, rev: string, run: LandRun) => Promise<VerifyRecord>;
};

/**
 * For each task with an approved, open team/* PR whose run ended: takes the newest such PR, and when its recorded
 * verify is missing, stale or red on a base behind main, rebases it onto origin/main. It pushes only an unchanged
 * patch-id, carries the approval to the new head, and records the verify there, so the merge sweep can merge it.
 * Returns one line per PR it touched.
 */
export async function refreshRedVerifies({ cwd, run, tasks, runOf, live, log = () => {}, verify = verifyAt }: RefreshOptions): Promise<string[]> {
  const core = await import("../harness-core/verify.mjs").catch(() => null);
  if (!core) return [];
  const git = (dir: string, ...argv: string[]) => run("git", argv, { cwd: dir, encoding: "utf8" });
  if ((await git(cwd, "fetch", "--quiet", "--no-write-fetch-head", "origin", `+refs/heads/main:${MAIN}`)).status !== 0) return [];
  const main = String((await git(cwd, "rev-parse", MAIN)).stdout).trim();
  const list = await run("gh", ["pr", "list", "--state", "open", "--base", "main", "--json", "number,url,headRefName,headRefOid,body", "--limit", "100"], { cwd, encoding: "utf8" }).catch(() => null);
  let prs: Json[] = [];
  try { prs = list?.status === 0 ? JSON.parse(list.stdout) : []; } catch { prs = []; }
  const out: string[] = [];
  const note = (line: string) => { log(line); out.push(line); };
  const seen = new Set<string>();
  for (const pr of [...prs].sort((a, b) => b.number - a.number)) {
    const runId = runOfBranch(String(pr.headRefName));
    if (!runId || !SHA.test(String(pr.headRefOid)) || live(runId)) continue;
    const task = headApproval(tasks.list(), pr.headRefOid, SWEEP, reviewersOf(runOf(runId), runOf));
    if (!task || task.status === "done" || seen.has(task.id)) continue;
    // The newest approved PR stands for its task; the sweep closes the others once it merges.
    seen.add(task.id);
    const record = core.parseRecord(pr.body);
    const current = record?.sha === pr.headRefOid;
    if (current && record?.exitCode === 0) continue;
    const ref = `refs/temmo/verify/${pr.number}`;
    if ((await git(cwd, "fetch", "--quiet", "--no-write-fetch-head", "origin", `+refs/pull/${pr.number}/head:${ref}`)).status !== 0) { note(`#${pr.number}: git fetch of its head failed`); continue; }
    try {
      const onMain = (await git(cwd, "merge-base", "--is-ancestor", main, pr.headRefOid)).status === 0;
      // A red record on a base that already holds main is a real failure: the builder fixes it, not a rebase.
      if (current && onMain) continue;
      let head = pr.headRefOid;
      if (!onMain) {
        const moved = await rebaseOntoMain({ run, git, cwd, pr, main });
        if (!moved.startsWith("rebased ")) { note(`#${pr.number}: not moved onto main ${main.slice(0, 12)}: ${moved}`); continue; }
        head = moved.slice("rebased ".length);
        await tasks.update(task.id, { progress: { by: SWEEP, text: `restacked ${pr.headRefOid} as ${head} onto main ${main.slice(0, 12)}: its verify was red on an old base; patch-id unchanged` } });
      }
      const result = await verify(pr.url, cwd, head, run);
      note(`#${pr.number} (${task.id}): ${head === pr.headRefOid ? "recorded" : `moved onto main as ${head.slice(0, 12)}, recorded`} verify: ${result.ok ? "passed" : result.error ?? `exit ${result.exitCode}`}`);
    } finally {
      await git(cwd, "update-ref", "-d", ref);
    }
  }
  return out;
}

/** Rebases pr onto main in a temp worktree and pushes it when the patch-id holds; "rebased <sha>" or why not. */
async function rebaseOntoMain({ run, git, cwd, pr, main }: { run: LandRun; git: (dir: string, ...argv: string[]) => Promise<Json>; cwd: string; pr: Json; main: string }): Promise<string> {
  const base = String((await git(cwd, "merge-base", main, pr.headRefOid)).stdout).trim();
  if (!SHA.test(base)) return "no merge base with main";
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-refresh-"));
  try {
    if ((await git(cwd, "worktree", "add", "--quiet", "--detach", dir, pr.headRefOid)).status !== 0) return "could not check out its head";
    if ((await git(dir, "rebase", "--quiet", main)).status !== 0) {
      await git(dir, "rebase", "--abort");
      return "rebase onto main conflicts";
    }
    const head = String((await git(dir, "rev-parse", "HEAD")).stdout).trim();
    if (!SHA.test(head)) return "rebase left no head";
    const before = await patchId(run, cwd, base, pr.headRefOid);
    if (!before || before !== await patchId(run, cwd, main, head)) return "the rebased diff changed; it needs a new review";
    // The lease refuses a branch someone pushed since the PR list was read.
    const pushed = await git(dir, "push", "--quiet", `--force-with-lease=refs/heads/${pr.headRefName}:${pr.headRefOid}`, "origin", `HEAD:refs/heads/${pr.headRefName}`);
    return pushed.status === 0 ? `rebased ${head}` : "push of the rebased branch refused";
  } finally {
    await git(cwd, "worktree", "remove", "--force", dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

// The stable patch-id of the diff from one commit to another; SHAs are checked hex, so the shell line is fixed.
async function patchId(run: LandRun, cwd: string, from: string, to: string): Promise<string> {
  const result = await run("sh", ["-c", 'git diff "$1" "$2" | git patch-id --stable', "sh", from, to], { cwd, encoding: "utf8" });
  return result.status === 0 ? String(result.stdout).trim().split(/\s+/)[0] ?? "" : "";
}
