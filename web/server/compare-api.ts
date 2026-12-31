// GET /api/compare?project=&thread= answers a thread's comparison, or null, with part=work what git says each finished attempt changed, with part=checks what the project's checks said, and with part=review what the reviewer answered; POST starts one or acts on it.
import { acpAgent } from "../../lib/acp-agents.ts";
import { allStopped, attemptViews, changeComparison, readComparison, settleNames } from "../../lib/comparison.ts";
import type { Comparison, ComparisonView } from "../lib/compare.ts";
import { createChecks, type ChecksDeps } from "./compare-checks.ts";
import { followKept, keepAttempt, uncommittedOf } from "./compare-keep.ts";
import { createReviews } from "./compare-review.ts";
import { workReader } from "./compare-work.ts";
import { runnerSocket } from "../../lib/runner-request.ts";
import { THREAD_ID } from "../../lib/threads.ts";
import { refuse, startComparison, type CompareProject, type StartDeps } from "./compare-start.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the request body and the queue are JSON
type Json = any;
export type CompareDeps = Omit<StartDeps, "starting"> & ChecksDeps & {
  hosted: boolean;
  sameOrigin: (request: Request) => void;
  caller: (request: Request) => void;
  projectFor: (name: unknown) => CompareProject;
};

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The attempts that are compared: those that finished their task. */
const finishedOf = ({ attempts }: ComparisonView) => attempts.filter((attempt) => attempt.phase === "finished").map((attempt) => attempt.n);

export function createCompareApi(deps: CompareDeps) {
  const starting = new Set<string>();
  const work = workReader(deps);
  const checks = createChecks(deps);
  const reviews = createReviews({ ...deps, work });

  // A queued start that left the queue has a session soon, or never: note when it left.
  async function noteQueue(project: CompareProject, comparison: Comparison): Promise<Comparison> {
    const waiting = comparison.attempts.filter((row) => row.state === "queued" && !row.leftQueueAt);
    if (!waiting.length) return comparison;
    const reply: Json = await deps.runner({ socket: runnerSocket(deps.env) }).queuedStarts().catch(() => null);
    if (reply?.status !== 200 || !Array.isArray(reply.body?.starts)) return comparison;
    const ids = new Set(reply.body.starts.map((item: Json) => item.id));
    if (waiting.every((row) => ids.has(row.queueId))) return comparison;
    return changeComparison(project.cfg, comparison.thread, (saved) => {
      for (const row of saved.attempts) if (row.state === "queued" && !row.leftQueueAt && !ids.has(row.queueId)) row.leftQueueAt = deps.now();
    });
  }

  async function view(project: CompareProject, stored: Comparison): Promise<ComparisonView> {
    const noted = await noteQueue(project, stored);
    const views = ({ thread, project: name, attempts }: Comparison) => attemptViews(project.cfg, { thread, project: name, attempts }, starting.has(thread), deps.now());
    const settled = noted.naming && allStopped(views(noted)) ? settleNames(project.cfg, stored.thread, (harness) => acpAgent(harness, deps.env)?.label) : noted;
    const { v: _v, review: _review, naming: _naming, ...comparison } = settled;
    const attempts = views(settled)
      .map((attempt) => (attempt.phase === "finished" ? { ...attempt, checking: checks.state(project, stored.thread, attempt.n) } : attempt));
    const reviewed = await reviews.reviewed(project, { ...comparison, attempts, stopped: false });
    for (const attempt of attempts) if (attempt.phase === "finished" && reviewed.includes(attempt.n)) attempt.reviewed = true;
    const uncommitted = comparison.kept ? await uncommittedOf(project, comparison, deps.env) : 0;
    return { ...comparison, attempts, stopped: allStopped(attempts), ...(uncommitted ? { uncommitted } : {}) };
  }

  return async function compare(request: Request): Promise<Response> {
    try {
      deps.caller(request);
      if (deps.hosted) refuse(403, "Comparing agents is unavailable in hosted mode");
      if (request.method === "GET") {
        const query = new URL(request.url).searchParams;
        const project = deps.projectFor(query.get("project"));
        const thread = query.get("thread") ?? "";
        if (!THREAD_ID.test(thread)) refuse(400, "Invalid thread id");
        const stored = readComparison(project.cfg, thread);
        const comparison = stored && await view(project, stored);
        if (comparison && query.get("part") === "checks") return json(200, { checks: await checks.view(project, comparison) });
        if (comparison && query.get("part") === "review") return json(200, { review: await reviews.view(project, comparison) });
        if (query.get("part") !== "work") {
          if (comparison) await followKept(project, comparison);
          return json(200, { comparison });
        }
        if (!comparison?.stopped) refuse(409, "The agents are still working");
        const read = await work(project, comparison, finishedOf(comparison));
        return json(200, { work: read.map(({ diff: _diff, ...item }) => item) });
      }
      deps.sameOrigin(request);
      const input: Json = await request.json().catch(() => refuse(400, "The body is not JSON"));
      const project = deps.projectFor(input?.project);
      if (input?.op === "start") {
        const started = await startComparison(project, input, { ...deps, starting });
        checks.sweep(project);
        return json(201, { comparison: await view(project, started) });
      }
      const stored = readComparison(project.cfg, String(input?.thread ?? ""));
      if (!stored) return refuse(404, "This thread holds no comparison");
      const comparison = await view(project, stored);
      // Closing what is left stays possible while the kept agent works on.
      if (input.op === "keep" && (comparison.stopped || comparison.kept)) {
        await keepAttempt(project, comparison, input.n, deps);
        return json(200, { comparison: await view(project, readComparison(project.cfg, stored.thread) ?? stored) });
      }
      if (!comparison.stopped) refuse(409, "The agents are still working");
      if (input.op === "checks") {
        if (input.commands !== undefined) checks.save(project, input.commands);
        await checks.run(project, comparison, finishedOf(comparison), input.again === true);
        return json(200, { checks: await checks.view(project, comparison) });
      }
      if (input.op === "review") {
        await reviews.open(project, comparison, input.again === true);
        return json(200, { review: await reviews.view(project, comparison) });
      }
      return refuse(400, "Unknown compare op");
    } catch (error) {
      const failed = error as Error & { status?: number; fields?: Record<string, unknown> };
      return json(failed.status || 500, { error: failed.message, ...failed.fields });
    }
  };
}
