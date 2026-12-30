/**
 * The wait-for-reset tick: the runner's durable schedule (runner/main.mjs) checks every minute for limit cards whose
 * plan is due and sends each planned session the one continuation message. Plans ride on the card's own JSON
 * (lib/limit-plan.ts), so a restart finds what it missed and the sent marks written under the card's lock keep a card
 * from sending twice. A member that is gone, replaced, already running, or that the operator wrote to after the
 * session's latest limit report — a typed prompt or a message from the app or phone — gets no message; the plan
 * still completes, so no card sends a second time.
 */
import { cardFile, readCard } from "./limit-alert.ts";
import { loadProjects } from "./config.ts";
import { sendMessage, type Cfg } from "./messaging.ts";
import { limitCards, type CardWithPlan, type LimitPlan } from "./limit-plan.ts";
import { lastOperatorPromptAt, listSessions, readOwned } from "./sessions/registry.ts";
import { withLock } from "./state.ts";
import { writeJson } from "./store.ts";

/** The one message a due plan sends each of its sessions; the runner's existing wake path delivers it. */
export const CONTINUE_MESSAGE = "The usage limit has reset. Continue where you stopped.";

export const LIMIT_PLAN_SCHEDULE = "limit-plan";
export const LIMIT_PLAN_STEP = "limit-plan.send";

/** Test seams; each defaults to the real bus send, session registry and operator-prompt record. */
export type LimitPlanDeps = {
  send?: typeof sendMessage;
  owned?: typeof readOwned;
  sessions?: typeof listSessions;
  promptAt?: typeof lastOperatorPromptAt;
};

export type LimitPlanRun = { sent: string[]; completed: string[] };

/** Writes a plan patch under the card's lock, re-reading first; a card whose plan was cancelled is left alone. */
async function markPlan(cfg: Cfg, id: string, patch: (plan: LimitPlan) => LimitPlan): Promise<void> {
  const file = cardFile(cfg, id);
  await withLock(file, async () => {
    const current: CardWithPlan | null = readCard(cfg, id);
    if (!current?.plan) return;
    writeJson(file, { ...current, plan: patch(current.plan) });
  });
}

/**
 * One project's due plans: every member of a due card that no send has covered, that still exists, was not replaced,
 * is not already running and that the operator has not written to after the session's latest limit report gets the
 * continuation message; each send is marked on the card before the next, so a crash leaves at most the one in flight
 * to repeat. The plan is marked done once every member was visited, skipped or not, so the card never sends again.
 */
async function sendDuePlans(cfg: Cfg, { now, deps = {} }: { now: number; deps?: LimitPlanDeps }): Promise<LimitPlanRun> {
  const sent: string[] = [];
  const completed: string[] = [];
  const send = deps.send ?? sendMessage;
  const ownedOf = deps.owned ?? readOwned;
  const listOf = deps.sessions ?? listSessions;
  const promptAt = deps.promptAt ?? lastOperatorPromptAt;
  for (const card of limitCards(cfg)) {
    const plan = card.plan;
    if (!plan || plan.done || !Number.isFinite(plan.dueAt) || plan.dueAt > now) continue;
    // A card the release path skipped still carries out an automatic plan; one the operator skipped sends nothing.
    const closed = Boolean(card.superseded || (card.skipped && !plan.auto));
    for (const member of card.sessions || []) {
      const target = `${member.peer}#${member.session}`;
      if (closed || plan.sent?.[target] || plan.canceled?.[target] || card.replacedBy?.length) continue;
      const owned = ownedOf(cfg, member.session);
      const listed = listOf(cfg).some((session) => session.id === target);
      if (!owned && !listed) continue; // gone: closed and moved, nothing left to wake
      if (owned?.replacedBy || owned?.status === "running") continue; // moved on, or already running
      // The operator writing first stops the continuation — unless the session reported a usage limit after that
      // write: a repeated report means the message could not have replaced the session's work, so the plan still wakes it.
      const wroteAt = promptAt({ ...cfg, peer: member.peer, session: member.session });
      if (wroteAt > plan.chosenAt && wroteAt > (plan.reported?.[target] ?? 0)) continue;
      await send(cfg, target, CONTINUE_MESSAGE);
      await markPlan(cfg, card.id, (current) => ({ ...current, sent: { ...current.sent, [target]: now } }));
      sent.push(target);
    }
    await markPlan(cfg, card.id, (current) => ({ ...current, done: true }));
    completed.push(card.id);
  }
  return { sent, completed };
}

/** Every enabled project's due plans; a project that throws is logged and the rest still run. */
export async function runLimitPlans({ env = process.env, log = () => {}, now = Date.now(), projects, deps = {} }: { env?: NodeJS.ProcessEnv; log?: (line: string) => void; now?: number; projects?: Cfg[]; deps?: LimitPlanDeps } = {}): Promise<LimitPlanRun> {
  const list = projects ?? loadProjects(env, { host: "runner" });
  const run: LimitPlanRun = { sent: [], completed: [] };
  for (const cfg of list) {
    try {
      const result = await sendDuePlans(cfg, { now, deps });
      run.sent.push(...result.sent);
      run.completed.push(...result.completed);
    } catch (error) {
      log(`${cfg.project}: limit-plan failed: ${(error as Error).message}`);
    }
  }
  return run;
}

// oxlint-disable-next-line typescript/no-explicit-any -- workflow step results are JSON
type Json = any;

/** The durable scheduled workflow the runner registers: one checkpointed step over every project, not re-run after a cut. */
export function limitPlanTick({ env = process.env, log = () => {}, projects }: { env?: NodeJS.ProcessEnv; log?: (line: string) => void; projects?: Cfg[] } = {}) {
  return async (scheduledTime: Date, actualTime: Date, wf: { step(name: string, fn: () => Promise<Json>, opts: { onCut: () => Json }): Promise<Json> }) => {
    const started = Date.now();
    const result = await wf.step(LIMIT_PLAN_STEP, () => runLimitPlans({ env, log, projects }), { onCut: () => ({ cut: "runner restarted during the tick; not re-run" }) });
    log(`limit-plan: ${result.sent.length} message(s) sent, ${result.completed.length} plan(s) finished in ${Date.now() - started} ms`);
    return { ...result, scheduledTime: scheduledTime.toISOString(), actualTime: actualTime.toISOString() };
  };
}
