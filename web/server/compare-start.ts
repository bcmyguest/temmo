// Starts one task with several agents (docs/threads.md "Compare attempts"): one resolved commit for all, one decision about
// the sandbox for all, one thread. The answer carries the thread; the attempts then start one after the other.
import { acpAgent } from "../../lib/acp-agents.ts";
import { attemptBranch, changeComparison, sweepComparisons, writeComparison } from "../../lib/comparison.ts";
import { nameOpen, runNames } from "../../lib/run-names.ts";
import { MAX_ATTEMPTS, type AttemptRow, type Comparison } from "../lib/compare.ts";
import { hostStartsAllowed } from "../../lib/config.ts";
import { runnerSocket } from "../../lib/runner-request.ts";
import { gatewayClause, type Gateway } from "../../lib/sandbox-gateway.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { gitRunner, resolveBase } from "../../lib/sessions/git-refs.ts";
import { checkPrompt, noSandboxReason, noSandboxRefusal, openshellHarnesses } from "../../lib/sessions/launch.ts";
import type { runnerClient } from "../../runner/client.ts";
import { promptTitle, type projectThreads } from "./threads.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- a project's config and a browser request are JSON
type Json = any;
export type CompareProject = { cfg: Json; threads?: ReturnType<typeof projectThreads> };
export type StartDeps = {
  env: NodeJS.ProcessEnv;
  now: () => number;
  runner: typeof runnerClient;
  rootOf: (project: CompareProject) => string;
  startable: (project: CompareProject) => readonly string[];
  startPlaces: (project: CompareProject) => string[];
  models: (project: CompareProject) => Promise<Record<string, string[]>>;
  checkGateway: Gateway["check"];
  /** Counts this comparison as one start; false within 10 seconds of the last. */
  takeGap: () => boolean;
  /** Threads whose attempts this server is starting now. */
  starting: Set<string>;
};
type Picked = { harness: string; model?: string };

const START_TIMEOUT_MS = 300_000;

export function refuse(status: number, message: string, fields: Record<string, unknown> = {}): never {
  throw Object.assign(new Error(message), { status, fields });
}

async function pickedAgents(input: Json, project: CompareProject, deps: StartDeps): Promise<Picked[]> {
  if (!Array.isArray(input) || input.length < 2 || input.length > MAX_ATTEMPTS) refuse(400, `Pick 2 to ${MAX_ATTEMPTS} agents`);
  const startable = deps.startable(project);
  const models = await deps.models(project);
  return input.map((item: Json) => {
    const { harness, model } = item ?? {};
    if (typeof harness !== "string" || !startable.includes(harness)) refuse(400, "That harness is not available for this project");
    if (!model) return { harness };
    if (typeof model !== "string" || !models[harness]?.includes(model)) refuse(400, "That model is not available for this harness");
    return { harness, model };
  });
}

/** Why at least one of these agents has no usable sandbox here, or "" when all have one. */
async function sandboxGap(agents: Picked[], project: CompareProject, deps: StartDeps): Promise<string> {
  const places = deps.startPlaces(project);
  for (const { harness } of agents) {
    if (!places.includes("openshell") || !openshellHarnesses(deps.env).includes(harness)) return noSandboxReason(project.cfg, harness, deps.env);
  }
  const down = await deps.checkGateway();
  return down ? gatewayClause(down) : "";
}

/** Checks everything a start can be refused for, then makes the thread and the record; the attempts start after the answer. */
export async function startComparison(project: CompareProject, input: Json, deps: StartDeps): Promise<Comparison> {
  const { cfg, threads } = project;
  if (!threads) refuse(503, "Comparing agents needs threads, which this message store does not have");
  const checked = checkPrompt(input.prompt);
  if (checked.error !== undefined) refuse(400, checked.error);
  const agents = await pickedAgents(input.agents, project, deps);
  const root = deps.rootOf(project);
  const gitFile = findExecutable("git", deps.env.PATH);
  if (!root || !gitFile) refuse(409, root ? "git is not installed" : "The project checkout is unavailable");
  const from = typeof input.base === "string" && input.base.trim() ? input.base.trim() : "HEAD";
  const base = await resolveBase(gitRunner(gitFile, deps.env), root, from);
  if (base.error !== undefined) refuse(400, base.error);
  // One answer for all: a comparison never runs one attempt in a sandbox and another on the host.
  const gap = await sandboxGap(agents, project, deps);
  if (gap && !hostStartsAllowed(deps.env) && input.noSandbox !== true) refuse(409, noSandboxRefusal(gap), { noSandbox: gap });
  if ((await deps.runner({ socket: runnerSocket(deps.env) }).health().catch(() => null))?.status !== 200) refuse(503, "The session runner is unavailable");
  if (!deps.takeGap()) refuse(429, "Wait 10 seconds between starts");

  const purpose = promptTitle(checked.text);
  const thread = await threads.client.create({ project: cfg.project, title: purpose || "Comparison", ...(purpose ? { purpose } : {}) });
  sweepComparisons(cfg, await threads.client.list(cfg.project, { archived: true }), deps.now());
  const names = runNames(agents, (harness) => acpAgent(harness, deps.env)?.label);
  const comparison: Comparison = {
    v: 1, thread: thread.id, project: cfg.project, prompt: checked.text, base: base.sha, from, createdAt: deps.now(),
    attempts: agents.map((agent, index) => ({ n: index + 1, ...agent, ...names[index], branch: attemptBranch(thread.id, index + 1), state: "waiting" })),
    ...(agents.some(nameOpen) ? { naming: true } : {}),
  };
  writeComparison(cfg, comparison);
  await threads.refresh();
  deps.starting.add(thread.id);
  void startAttempts(project, comparison, gap ? "worktree" : "openshell", deps).finally(() => deps.starting.delete(thread.id));
  return comparison;
}

// One after the other, so the runner's sandbox limit counts each before the next asks.
async function startAttempts(project: CompareProject, comparison: Comparison, place: "openshell" | "worktree", deps: StartDeps): Promise<void> {
  const { thread, base, prompt } = comparison;
  const settle = (n: number, fields: Partial<AttemptRow>) => {
    // The operator may delete the state meanwhile; the other attempts still start.
    try { changeComparison(project.cfg, thread, (saved) => { Object.assign(saved.attempts[n - 1], fields); }); } catch (error) { console.error(`temmo compare ${thread}: ${(error as Error).message}`); }
  };
  for (const { n, harness, model, branch } of comparison.attempts) {
    settle(n, { state: "starting" });
    const result = await deps.runner({ socket: runnerSocket(deps.env), timeoutMs: START_TIMEOUT_MS })
      .start({ project: comparison.project, harness, prompt, place, base, branch, attempt: { of: thread, n }, system: false, ...(model ? { model } : {}) })
      .catch((error: Error) => ({ status: 503, body: { error: `The session runner did not answer: ${error.message}` } }));
    const body: Json = result.body ?? {};
    if (result.status === 202) settle(n, { state: "queued", queueId: body.queueId });
    else if (result.status !== 201) settle(n, { state: "refused", reason: String(body.error || "The runner refused the start") });
    else {
      settle(n, { state: "started", session: body.session });
      // The next thread sync puts it there if this fails.
      await project.threads?.joinAttempt(thread, body.session).then(() => project.threads?.refresh()).catch(() => undefined);
    }
  }
}
