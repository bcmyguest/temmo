// Closes the threads whose pull requests merged, and reopens the closed ones a helper works for (docs/threads.md "Closing").
import type { ThreadClient } from "./threads.ts";
import { landRun } from "../../lib/land.ts";
import { parseWorktreeList } from "../../lib/sessions/git-refs.ts";
import { closedByItself } from "../../lib/thread-closing.ts";
import { projectFleet } from "../lib/fleet-threads.ts";
import { isHelper, linkHelpers } from "../lib/helper-threads.ts";
import type { Agent, Thread } from "../lib/thread-groups.ts";

export type FoundPr = { number: number; url: string; state: string; isDraft?: boolean; headRefName: string; baseRefName: string; isCrossRepository?: boolean; mergedAt?: string | null };
/** One project as the pass reads it; branches holds the branch each worktree is on, folders where each session works, liveRuns the pattern runs not finished. */
export type ClosingProject = {
  project: string; root: string; threads: Thread[]; agents: Agent[]; items: Parameters<typeof projectFleet>[3];
  branches: Map<string, string>; folders: Map<string, string>; liveRuns: Set<string>; client: Pick<ThreadClient, "update" | "attachPr">; refresh: () => Promise<void>;
};
type TreeLister = (root: string) => Promise<Map<string, string>>;
type PrLister = (root: string) => Promise<FoundPr[]>;
export type ClosingPlan = { close: Thread[]; reopen: Thread[] };
type PrState = "draft" | "open" | "merged" | "closed";

const PASS_MS = 5 * 60_000;
// A session that just reported the merge often has one more thing to say.
export const REST_MS = 10 * 60_000;
// A project whose pull requests cannot be read (no GitHub remote, no sign-in) is asked again this much later.
const RETRY_MS = 60 * 60_000;
const GH_TIMEOUT_MS = 60_000;
const PR_ARGS = ["pr", "list", "--state", "all", "--search", "sort:updated-desc", "--limit", "100", "--json", "number,url,state,isDraft,headRefName,baseRefName,isCrossRepository,mergedAt"];
const SHARED_BRANCHES = new Set(["", "main", "master", "HEAD"]);
const LIVE = ["waiting", "working", "afk"];

/** The project's most recently updated pull requests. */
async function listPrs(root: string): Promise<FoundPr[]> {
  const result = await landRun("gh", PR_ARGS, { cwd: root }, GH_TIMEOUT_MS);
  if (result.status !== 0) throw new Error(String(result.stderr ?? "").trim().split("\n").at(-1) || "gh pr list failed");
  return JSON.parse(String(result.stdout));
}

/** The branch each of the project's worktrees is on, by folder; no thread or session record holds it. */
export async function listTrees(root: string): Promise<Map<string, string>> {
  const result = await landRun("git", ["worktree", "list", "--porcelain"], { cwd: root }, GH_TIMEOUT_MS);
  return new Map(parseWorktreeList(String(result.stdout)).flatMap(tree => (tree.branch ? [[tree.path, tree.branch.replace(/^refs\/heads\//, "")]] : [])));
}

const open = (thread: Thread) => thread.status !== "archived";
const closable = (thread: Thread) => open(thread) && !thread.pinned && thread.status !== "snoozed";
const stateOf = (pr: FoundPr): PrState => (pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open");

/** The branches that are this thread's alone: its own, and the ones its worktree and its sessions' worktrees are on. */
function branchesOf(thread: Thread, { root, threads, branches, folders }: ClosingProject): string[] {
  const inRoot = !thread.worktree || thread.worktree === root;
  const own = thread.branch || "";
  // The project folder holds many threads, so its branch names one only when no other open thread has it.
  const shared = inRoot && threads.some(other => other !== thread && open(other) && other.branch === own);
  const current = inRoot ? [] : [thread.worktree || "", ...(thread.sessions || []).map(id => folders.get(id) || "")].filter(folder => folder !== root).map(folder => branches.get(folder) || "");
  return [...new Set([...(shared ? [] : [own]), ...current])].filter(branch => !SHARED_BRANCHES.has(branch));
}

/** The pull requests of one thread: those already on it by number, and those from its branches. */
export function prsOf(thread: Thread, project: ClosingProject, found: FoundPr[]): FoundPr[] {
  const heads = branchesOf(thread, project);
  const known = new Set((thread.prs || []).map(pr => pr.url || pr.number));
  return found.filter(pr => {
    if (known.has(pr.url) || known.has(pr.number)) return true;
    // A fork's branch, or a merge from before the thread, only shares the name.
    if (pr.isCrossRepository || (pr.mergedAt && Date.parse(pr.mergedAt) <= (thread.createdAt || 0))) return false;
    return heads.some(head => pr.headRefName === head || (Boolean(thread.patternRun) && pr.headRefName.startsWith(head + "--")));
  });
}

/** True when every pull request of the thread is finished and at least one merged. */
const merged = (thread: Thread) => Boolean(thread.prs?.some(pr => pr.state === "merged") && thread.prs.every(pr => pr.state === "merged" || pr.state === "closed"));

/** What one pass changes: the threads to close as merged, helpers included, and the closed ones to bring back. */
export function closingPlan(projects: ClosingProject[], now: number): ClosingPlan {
  const rows = new Map(projects.map(item => [item.project, projectFleet(item.project, item.threads, item.agents, item.items, now)]));
  const linked = linkHelpers(projects.map(item => ({ project: item.project, threads: item.threads, rows: rows.get(item.project) || [] })));
  const rowOf = new Map([...rows.values()].flat().map(row => [row.id, row]));
  const agentOf = new Map(projects.flatMap(item => item.agents.map((agent): [string, Agent] => [agent.id, agent])));
  const liveRuns = new Set(projects.flatMap(item => [...item.liveRuns]));
  const all = [...linked.threads.values()].flat();
  const helpersOf = (thread: Thread) => all.filter(helper => isHelper(helper) && helper.parent?.id === thread.id);
  const resting = (thread: Thread): boolean => {
    const row = rowOf.get(thread.id);
    if (thread.patternRun && liveRuns.has(thread.patternRun)) return false;
    if (row && (LIVE.includes(row.state) || row.failedAt !== undefined)) return false;
    return (thread.sessions || []).every(id => now - (Number(agentOf.get(id)?.lastActivityAt) || 0) >= REST_MS);
  };
  const close = new Set<Thread>();
  for (const thread of all) {
    if (!closable(thread) || thread.closedReason === "reopened" || !merged(thread)) continue;
    const helpers = helpersOf(thread);
    if (![thread, ...helpers].every(resting)) continue;
    for (const done of [thread, ...helpers.filter(closable)]) close.add(done);
  }
  const reopen = all.filter(thread => closedByItself(thread) && helpersOf(thread).some(helper => LIVE.includes(rowOf.get(helper.id)?.state || "")));
  return { close: [...close], reopen };
}

/** The pass over every project, on a timer while `enabled`; one project's failure leaves the others alone. */
export function createThreadClosing({ enabled, projects, prs = listPrs, trees = listTrees, now = Date.now, log = console.error }: {
  enabled: () => boolean; projects: () => ClosingProject[]; prs?: PrLister; trees?: TreeLister; now?: () => number; log?: (line: string) => void;
}) {
  const retryAt = new Map<string, number>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;

  /** Records the pull requests found for a project's open threads; the threads then carry them. */
  async function record(read: ClosingProject): Promise<ClosingProject> {
    if (!read.root || !read.threads.some(open) || now() < (retryAt.get(read.project) || 0)) return read;
    const item = { ...read, branches: await trees(read.root).catch(() => read.branches) };
    const wanted = item.threads.filter(thread => open(thread) && (thread.prs?.length || branchesOf(thread, item).length));
    if (!wanted.length) return item;
    try {
      const found = await prs(item.root);
      const updated = new Map<string, Thread>();
      for (const thread of wanted) {
        for (const pr of prsOf(thread, item, found)) {
          const state = stateOf(pr);
          if (thread.prs?.some(known => known.number === pr.number && known.state === state)) continue;
          updated.set(thread.id, await item.client.attachPr(thread.id, { number: pr.number, url: pr.url, head: pr.headRefName, base: pr.baseRefName, state, found: true }));
        }
      }
      return { ...item, threads: item.threads.map(thread => {
        const fresh = updated.get(thread.id);
        return fresh ? { ...thread, prs: fresh.prs, closedReason: fresh.closedReason } : thread;
      }) };
    } catch (error) {
      retryAt.set(item.project, now() + RETRY_MS);
      log(`temmo-ui: pull requests of ${item.project} not read, trying again in an hour: ${(error as Error).message}`);
      return item;
    }
  }

  async function run(): Promise<void> {
    const read: ClosingProject[] = [];
    for (const item of projects()) read.push(await record(item));
    const { close, reopen } = closingPlan(read, now());
    const clientOf = new Map(read.flatMap(item => item.threads.map(thread => [thread.id, item.client] as const)));
    for (const thread of close) await clientOf.get(thread.id)?.update(thread.id, { status: "archived", closedReason: "merged" });
    for (const thread of reopen) await clientOf.get(thread.id)?.update(thread.id, { status: "active" });
    await Promise.all(read.map(item => item.refresh()));
  }

  /** One pass; a call during a pass joins it. */
  function pass(): Promise<void> {
    if (!enabled()) return Promise.resolve();
    running ??= run().catch(error => log(`temmo-ui: closing finished threads failed: ${(error as Error).message}`)).finally(() => { running = null; });
    return running;
  }

  function start(): void {
    timer ??= setInterval(pass, PASS_MS);
    timer.unref?.();
  }

  return { pass, start, close: () => clearInterval(timer) };
}
