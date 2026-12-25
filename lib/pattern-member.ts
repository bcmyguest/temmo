// The pattern member glue: what the runner does for a role of a pattern run outside its turn's own events. A live role
// fails over when its session is gone or its harness refuses (failoverMember); a turn that ends with no handoff is nudged
// (nudgeMember) and fails over once the nudges are spent; the reaper settles stuck runs and fails dead roles over
// (reapPatternRuns); and a run whose team PR has failing checks wakes its live role (wakeOnFailedChecks). The runner passes
// its effects in as seams, so this runs and is tested without a runner (test/pattern-member.test.mjs).
import { MAX_BODY_CHARS } from "./config.ts";
import { projectRoot } from "./sessions/launch.ts";
import { idlesAtPrCap, prCapEnd, prCapHeld } from "./factory-pr-cap.ts";
import { listOwned } from "./sessions/registry.ts";
import type { LandRun } from "./land.ts";
import { teamPrs } from "./merge-sweep.ts";
import { checkWakePlan, checkWakeText, describeFailures, patternCheckWakes } from "./pattern-checks.ts";
import { CALL_PREFIX, failoverRole, isCallAddress, listRuns, runStatus, sessionsOfRun, settleRun, switchRole } from "./pattern-runs.ts";
import { validateMember } from "./catalog/teams.ts";
import { parseHarnessModel } from "./harness.ts";
import { nudgePlan, patternNudges } from "./pattern-nudge.ts";
import { staleRoles, stallLimits, type Stale } from "./pattern-stall.ts";
import { patternWorkflowId } from "./pattern-workflow.ts";
import { openQuestions } from "./questions.ts";
import { needsDecision, openTasks } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness protocol frames, session records and runner requests are JSON
type Json = any;

/** The runner's effects the member glue needs: its clock, log, owned-record save, start, queued-start wait, sessions, close, advance, cancel and send. */
export type PatternMemberSeams = {
  env: NodeJS.ProcessEnv;
  now: () => number;
  log: (line: string) => void;
  /** Persists a session's owned record. */
  save: (s: Json) => void;
  /** The runner's start of a session for a pattern run (a queued start answers with its queue id). */
  start: (options: Json, patternRun?: string) => Promise<Json>;
  /** Waits for a queued start's outcome. */
  awaitQueued: (queueId: string) => Promise<Json>;
  configs: Map<string, Json>;
  patternConfig: (project: string) => Json;
  sessions: Map<string, Json>;
  close: (address: string) => Promise<Json>;
  advance: (request: Json) => Promise<Json>;
  /** Cancels a durable workflow by id. */
  cancel: (workflowId: string) => Promise<Json>;
  send: (address: string, options: Json) => Promise<Json>;
  landRun: LandRun;
};

// How often a replaced session's record is checked for a turn still running (a switch's deferred close).
const SWITCH_IDLE_POLL_MS = 250;

// The reaper's words for a stale role's state, in the reason it settles the run with.
const STALE_WORDS = { dead: "session gone", idle: "idle", stuck: "stuck in a turn" } as const;

export function createPatternMember(seams: PatternMemberSeams) {
  const { env, now, log, save, start, awaitQueued, configs, patternConfig, sessions, close, advance, cancel, send, landRun } = seams;

  /** A pattern role's start: a queued one is awaited here, so the role gets its session when the slot frees. */
  async function startAndWait(options: Json, patternRun?: Json) {
    const reply: Json = await start(options, patternRun);
    if (reply?.status !== "queued") return reply;
    const out: Json = await awaitQueued(reply.queueId);
    if (out?.status === "started") return out;
    throw Object.assign(new Error(out?.detail ?? `queued start ${reply.queueId} ended without a session`), { status: out?.code ?? 502 });
  }

  /**
   * Moves the session's live role to the next model of its fallback chain. Returns true when the session no longer holds the
   * role (replaced, or the run failed with the chain spent), so its loop closes it. A run that fails ends its workflow too.
   */
  async function failoverMember(s: Json, reason: string) {
    const { project, patternRun, address } = s.record;
    try {
      const cfg = patternConfig(project);
      const result = await failoverRole(cfg, patternRun, address, reason, { env, start: (_cfg: Json, { patternRun: run, ...options }: Json) => startAndWait({ ...options, project }, run) });
      if (result.status === "ignored") return false;
      log(`pattern ${patternRun}: ${address} ${result.status === "replaced" ? `replaced by ${result.session} (${result.label})` : `failed: ${result.detail}`}`);
      if (result.status === "replaced") s.replacedBy = result.session;
      else void endPatternWorkflow(project, patternRun);
      return true;
    } catch (error: Json) {
      log(`pattern ${patternRun}: failover of ${address} failed: ${error.message}`);
      return false;
    }
  }

  /**
   * After a pattern role's turn (inside run.wait, so a replay answers from the record): a handoff clears the nudge count;
   * a successful turn with none, unless it answered a message, sets done.nudge to the next nudge text, or, with the
   * nudges spent, fails the role over (the run fails when its chain is spent).
   */
  async function nudgeMember(s: Json, done: Json, turn: Json) {
    if (done.handoff) {
      if (s.record.patternNudge) { delete s.record.patternNudge; save(s); }
      return;
    }
    if (done.outcome !== "success" || done.restart || turn.messageIds?.length) return;
    // A role waiting on the operator is neither nudged nor counted; the answer's turn counts as usual.
    if (waitsOnOperator(s)) return;
    let run;
    try { run = runStatus(patternConfig(s.record.project), s.record.patternRun); } catch { return; }
    // A factory PM or lane told to wait at the open PR cap obeys by ending its turn; the tick wakes it.
    if (prCapHeld(patternConfig(s.record.project), now()) && idlesAtPrCap(run, s.record.address, tasksIn(s.record.project))) return;
    const plan = nudgePlan(run, s.record.address, s.record.patternNudge, patternNudges(env));
    if (plan.action === "nudge") {
      s.record.patternNudge = plan.state;
      save(s);
      done.nudge = plan.text;
      log(`pattern ${run.id}: nudged ${s.record.address} (${plan.state.count})`);
    } else if (plan.action === "exhausted") {
      delete s.record.patternNudge;
      save(s);
      if (await failoverMember(s, plan.reason)) done.replaced = true;
    }
  }

  function tasksIn(project: string): Json[] {
    try { return openTasks(project, env).list(); } catch { return []; }
  }

  // Time spent waiting at the open PR cap is not idle time: the idle limit counts from the end of the hold.
  function waitedAtPrCap(cfg: Json, run: Json, item: Stale, idleMs: number): boolean {
    if (item.state !== "idle" || run.definition?.name !== "factory") return false;
    const end = prCapEnd(cfg, now());
    return end !== undefined && now() - end < idleMs && idlesAtPrCap(run, item.address, tasksIn(cfg.project));
  }

  // An unanswered ask_question, an open approval card, or a task question this session put to the operator.
  function waitsOnOperator(s: Json): boolean {
    if (s.record.approvals?.length || openQuestions(s.cfg).length) return true;
    try {
      return openTasks(s.record.project, env).list().some((task: Json) => needsDecision(task) && task.question?.by === s.record.address);
    } catch {
      return false;
    }
  }

  // A run settled outside its workflow (failover with the chain spent, or the stall reaper): cancel the workflow and close its roles.
  async function endPatternWorkflow(project: Json, runId: string) {
    await cancel(patternWorkflowId(runId)).catch((error: Json) => log(`could not cancel pattern ${runId}: ${error.message}`));
    await releasePatternSessions(project, runId);
  }

  /**
   * One pass over the running runs: a live role whose session is gone fails over after the offline limit; a role idle past the
   * idle limit, or gone that long, settles the run as failed. Returns what it did, for the log and tests.
   */
  async function reapPatternRuns() {
    const limits = stallLimits(env);
    const activity = (address: string) => sessions.get(address)?.lastActivityAt;
    const acted: Json[] = [];
    for (const cfg of configs.values()) {
      if (!cfg.enabled) continue;
      const owned = new Map(listOwned(cfg).map((record: Json) => [record.address, record]));
      for (const run of listRuns(cfg)) {
        if (run.status !== "running" || !run.runner) continue;
        const parent = endedParent(cfg.project, run);
        const stale = parent ? [] : staleRoles(run, owned, { now: now(), activity, ...limits }).filter((item) => !waitedAtPrCap(cfg, run, item, limits.idleMs));
        const fail = stale.find((item) => item.action === "fail");
        const reason = parent ?? (fail ? `role ${fail.role} ${STALE_WORDS[fail.state]} since ${new Date(fail.since).toISOString()} (${fail.address})` : null);
        if (reason) {
          await settleRun(patternConfig(cfg.project), run.id, reason);
          await endPatternWorkflow(cfg.project, run.id);
          log(`pattern ${run.id}: settled as failed: ${reason}`);
          acted.push({ project: cfg.project, run: run.id, action: "fail", reason });
          continue;
        }
        for (const reported of await reportCalls(cfg.project, run)) acted.push(reported);
        for (const item of stale.filter((entry) => entry.action === "failover")) {
          const result = await failoverRole(patternConfig(cfg.project), run.id, item.address, `session gone since ${new Date(item.since).toISOString()}`, {
            env, start: (_cfg: Json, { patternRun: id, ...options }: Json) => startAndWait({ ...options, project: cfg.project }, id),
          }).catch((error: Json) => ({ status: "failed", detail: error.message }));
          if (result.status === "failed") await endPatternWorkflow(cfg.project, run.id);
          log(`pattern ${run.id}: ${item.address} ${result.status}${"detail" in result ? `: ${result.detail}` : ""}`);
          acted.push({ project: cfg.project, run: run.id, action: "failover", address: item.address, result });
          if (result.status === "failed") break;
        }
      }
    }
    return acted;
  }

  /**
   * One pass over running pattern runs: a run whose team/<id> PR has failing checks wakes its live role with the failure,
   * at most patternCheckWakes times per PR head SHA. Returns the wakes, for the log and tests.
   */
  async function wakeOnFailedChecks() {
    const max = patternCheckWakes(env);
    const woke: Json[] = [];
    if (max <= 0) return woke;
    for (const cfg of configs.values()) {
      if (!cfg.enabled) continue;
      const runs = listRuns(cfg).filter((run: Json) => run.status === "running" && run.runner);
      if (!runs.length) continue;
      let root: string, prs: Json[];
      try {
        root = projectRoot(cfg.project, env);
        prs = await teamPrs(landRun, root);
      } catch (error: Json) {
        log(`pattern check wakes for ${cfg.project}: ${error.message}`);
        continue;
      }
      for (const run of runs) {
        const pr = prs.find((item: Json) => item.headRefName === `team/${run.id}`);
        const plan = pr ? checkWakePlan(run, pr, (address) => sessions.get(address)?.record.patternCheckWake, max) : { action: "none" as const };
        if (plan.action !== "wake") continue;
        const s = sessions.get(plan.address);
        if (!s || s.record.status === "ended") continue;
        const text = checkWakeText(run, plan.role, pr, await describeFailures(plan.failing, landRun, root), plan.state, max, MAX_BODY_CHARS);
        try {
          await send(plan.address, { text, dedupe: `checks:${run.id}:${plan.state.sha}:${plan.state.count}` });
        } catch (error: Json) {
          log(`pattern ${run.id}: could not wake ${plan.address} on failing checks: ${error.message}`);
          continue;
        }
        s.record.patternCheckWake = plan.state;
        save(s);
        log(`pattern ${run.id}: woke ${plan.address} on failing checks of #${pr.number} (${plan.state.count})`);
        woke.push({ project: cfg.project, run: run.id, address: plan.address, pr: pr.number, sha: plan.state.sha, count: plan.state.count });
      }
    }
    return woke;
  }

  // A child run whose parent run is no longer running has no one to report to: why, or null while the parent runs.
  function endedParent(project: string, run: Json): string | null {
    const id = run.parent?.run;
    if (typeof id !== "string") return null;
    let status = "missing";
    try { status = runStatus(patternConfig(project), id).status; } catch { /* the parent's run file is gone */ }
    return status === "running" || status === "suspended" ? null : `parent run ${id} is ${status}`;
  }

  /** Advances each live call role whose child run ended, on "done" or "failed"; a parent with no matching handoff fails. */
  async function reportCalls(project: string, run: Json) {
    const acted: Json[] = [];
    const cfg = patternConfig(project);
    for (const { role, index } of run.live ?? []) {
      const address = run.instances?.[role]?.[index] || (index === 0 ? run.sessions?.[role] : "");
      if (!isCallAddress(address)) continue;
      let child;
      try { child = runStatus(cfg, address.slice(CALL_PREFIX.length)); } catch { child = { status: "failed", error: `child run ${address} is missing` }; }
      if (child.status !== "done" && child.status !== "failed") continue;
      const event = child.status === "done" ? "done" : "failed";
      const note = String(child.status === "failed" ? child.error ?? "failed" : child.handoffs?.at(-1)?.note ?? "").slice(0, 1000);
      try {
        await advance({ project, id: run.id, event, note, caller: address });
        acted.push({ project, run: run.id, action: "call", address, event });
      } catch (error: Json) {
        // Another report advanced it first: the call no longer holds a live token.
        const latest = runStatus(cfg, run.id);
        const still = latest.status === "running" && (latest.live ?? []).some((token: Json) => token.role === role && token.index === index && (latest.instances?.[role]?.[index] || latest.sessions?.[role]) === address);
        if (!still) continue;
        const reason = `call role ${role} got "${event}" from ${address} and could not advance: ${error.message}`;
        await settleRun(cfg, run.id, reason);
        await endPatternWorkflow(project, run.id);
        acted.push({ project, run: run.id, action: "fail", reason });
      }
      log(`pattern ${run.id}: ${role} ${address} ${event}`);
    }
    return acted;
  }

  /**
   * The operator's switch of a live role to another model (the run view's Switch model). `target` is checked the way the DOT
   * parser checks a member; a session with a turn in flight is refused, so no turn is cut. The role moves through switchRole
   * (the brief, its last handoff and a takeover line carry over, and the run records an "operator" failover), then the
   * replaced session closes. A move that fails leaves the run and its role as they were.
   */
  async function switchMember(project: Json, runId: string, address: string, target: string, models?: Json) {
    const cfg = patternConfig(project);
    const member = await validateMember(target, cfg, env, models).catch((error: Json) => { throw Object.assign(new Error(error.message), { status: 400 }); });
    const parsed = parseHarnessModel(member);
    if (!parsed?.model) throw Object.assign(new Error(`name a model as harness:model, got "${target}"`), { status: 400 });
    const s = sessions.get(address);
    if (s?.record.status === "running") throw Object.assign(new Error(`${address} is in a turn; switch it once the turn ends`), { status: 409 });
    const result = await switchRole(cfg, runId, address, parsed, {
      env, start: (_cfg: Json, { patternRun: run, ...options }: Json) => startAndWait({ ...options, project }, run),
    }).catch((error: Json) => { throw Object.assign(new Error(error.message), { status: error.status ?? 409 }); });
    if (result.status === "ignored") throw Object.assign(new Error(result.detail), { status: 409 });
    if (result.status === "failed") throw Object.assign(new Error(`could not switch ${address}: ${result.detail}`), { status: 409 });
    if (s) { s.replacedBy = result.session; save(s); }
    // A turn the old session started while its replacement came up runs to its end: the close waits for it, never cuts it.
    if (sessions.get(address)?.record.status === "running") {
      log(`pattern ${runId}: ${address} is in a turn; it closes when the turn ends`);
      void closeWhenIdle(address, runId);
    } else {
      await close(address).catch((error: Json) => log(`pattern ${runId}: could not close ${address} after the switch: ${error.message}`));
    }
    log(`pattern ${runId}: ${address} switched to ${result.label} as ${result.session}`);
    return result;
  }

  /** Closes a session once it is out of its turn, polling its owned record; the switch that asked does not wait on the turn. */
  async function closeWhenIdle(address: string, runId: string) {
    while (sessions.get(address)?.record.status === "running") await new Promise((resolve) => setTimeout(resolve, SWITCH_IDLE_POLL_MS));
    await close(address).catch((error: Json) => log(`pattern ${runId}: could not close ${address} after the switch: ${error.message}`));
  }

  // A run that reached done or failed closes its role sessions, so a team's sandbox is synced back and released.
  async function releasePatternSessions(project: Json, runId: string) {
    let run;
    try { run = runStatus(patternConfig(project), runId); } catch { return null; }
    const open = sessionsOfRun(run).map((address) => sessions.get(address)).filter((s) => s && s.record.status !== "ended");
    await Promise.all(open.map((s) => close(s.record.address).catch((error: Json) => log(`could not close ${s.record.address} after run ${runId}: ${error.message}`))));
    return open.length;
  }

  return { startAndWait, failoverMember, nudgeMember, waitsOnOperator, endPatternWorkflow, reapPatternRuns, wakeOnFailedChecks, endedParent, reportCalls, releasePatternSessions, switchMember };
}
