// The automatic "wait" branch: with defaults.json "limitAction": "wait" and a card whose reset is known, an
// automatic limit report (the runner's rate_limit_event, the hook's StopFailure) starts no replacement. It stores
// the wait-for-reset plan on the card with auto: true, posts one line that says the reporting session continues
// at the reset, and answers {status: "waiting"}; the runner's limit-plan tick (lib/limit-plan-tick.ts) carries the
// continuation out. With "replace", or an unknown reset, autoWait answers null and the caller starts a replacement
// as it does today.
import { limitAction } from "./concurrency.ts";
import { broadcastTopic } from "./config.ts";
import { cardFile, readCard, who, type Decided, type FailedAlert, type StartedAlert, startAuto } from "./limit-alert.ts";
import type { availableHarnesses, startSession } from "./sessions/launch.ts";
import type { listModels } from "./models.ts";
import type { publish, Cfg } from "./messaging.ts";
import { CHAIN_MAX } from "./limit-chain.ts";
import { cancelOtherPlans, planDueAt, resetDayClock, type CardWithPlan, type LimitPlan } from "./limit-plan.ts";
import { withLock } from "./state.ts";
import { writeJson } from "./store.ts";

export interface WaitedAlert { status: "waiting"; id: string; line?: string }

const knownReset = (at: unknown): at is number => Number.isFinite(at);

// The one line the wait branch posts: who continues and when, in the same clock the composer's strip shows; a reset on
// another day carries its weekday.
function waitLine(card: CardWithPlan, address: string, dueAt: number, now: number): string {
  const member = (card.sessions || []).find((s) => `${s.peer}#${s.session}` === address) ?? card.sessions?.at(-1);
  return `Usage limit: ${who(card.harness, member?.model || undefined)} continues at ${resetDayClock(dueAt, now)}.`;
}

/**
 * The wait branch of one automatic report. Under the card's lock the plan is stored or extended: a session the
 * open plan has not announced yet gets the line and its mark, a session it already announced gets none, so a
 * repeated report is silent. A card whose plan is done or cancelled for this session is replanned from scratch,
 * keeping the marks of the sessions they still cover. A busy lock or a missing card answers null: the caller
 * starts a replacement, which is what happens today.
 */
export async function autoWait(cfg: Cfg, pending: { id: string }, { send, env, now }: { send: typeof publish; env: NodeJS.ProcessEnv; now: number }): Promise<WaitedAlert | null> {
  if (limitAction(env) !== "wait") return null;
  const card = readCard(cfg, pending.id);
  if (!card || !knownReset(card.resetsAt)) return null;
  const address = `${cfg.peer}#${cfg.session}`;
  const file = cardFile(cfg, pending.id);
  const held = await withLock(file, async (): Promise<{ card: CardWithPlan; line: string | null; fresh: boolean } | null> => {
    const current: CardWithPlan | null = readCard(cfg, pending.id);
    if (!current || !knownReset(current.resetsAt)) return null;
    const plan = current.plan;
    if (plan && !plan.done && !plan.canceled?.[address]) {
      // A repeated report posts no second line, but moves the session's latest-report mark: the tick continues
      // the session unless the operator wrote after this report.
      if (plan.notified?.[address]) {
        writeJson(file, { ...current, plan: { ...plan, reported: { ...plan.reported, [address]: now } } });
        return { card: current, line: null, fresh: false };
      }
      const notified = { ...plan.notified, [address]: now };
      // This report is the session's latest one too: a session joining the open plan (a second agent reporting the
      // same window) gets its mark, so the operator's earlier write to it cannot stop its own continuation.
      writeJson(file, { ...current, plan: { ...plan, notified, reported: { ...plan.reported, [address]: now } } });
      return { card: current, line: waitLine(current, address, plan.dueAt, now), fresh: false };
    }
    // A fresh plan for this report: the reporting session's own old marks are spent, the others still hold.
    const kept = (marks: Record<string, number> | undefined) => Object.fromEntries(Object.entries(marks ?? {}).filter(([other]) => other !== address));
    const next: LimitPlan = { dueAt: planDueAt(current.resetsAt), chosenAt: now, auto: true, notified: { [address]: now }, reported: { [address]: now } };
    if (plan?.sent) next.sent = kept(plan.sent);
    if (plan?.canceled) next.canceled = kept(plan.canceled);
    writeJson(file, { ...current, plan: next });
    return { card: current, line: waitLine(current, address, next.dueAt, now), fresh: true };
  });
  if (!held.locked || !held.value) return null;
  const { card: planned, line, fresh } = held.value;
  // One message per session: this plan's sessions lose their older open plans on any other card.
  if (fresh) await cancelOtherPlans(cfg, planned, now);
  if (line) await send(cfg, broadcastTopic(planned.project), line, { title: line, priority: 3 }).catch(() => {});
  return { status: "waiting", id: pending.id, ...(line ? { line } : {}) };
}

/**
 * What an automatic report ends with: the wait branch when the setting says "wait" and the reset is known, a
 * replacement otherwise. Any other answer ("sent", "duplicate") passes through untouched.
 */
export async function autoAction(cfg: Cfg, decided: Decided | StartedAlert | FailedAlert, { start, send, env, now, listed, available }: {
  start: typeof startSession; send: typeof publish; env: NodeJS.ProcessEnv; now: number; listed: typeof listModels; available: typeof availableHarnesses;
}): Promise<Decided | StartedAlert | FailedAlert | WaitedAlert> {
  if (decided.status !== "auto") return decided;
  return (await autoWait(cfg, decided, { send, env, now })) ?? startAuto(cfg, decided, { start, send, env, now, listed, available });
}

/**
 * The line an automatic report posts when no replacement started, and the plan behind it. Under the card's lock a
 * known reset stores the automatic wait plan on the card releaseAuto just skipped — the tick honours plan.auto there
 * — and the line says when the agent continues. An unknown reset, a busy lock or a plan already done stores nothing
 * and keeps the line as it was. A chain the cap ended names the cap; a chain every fallback limits says so.
 */
export async function fallbackEnd(cfg: Cfg, id: string, plan: { blocked: boolean; session: string; capped: boolean }, last: string, now: number): Promise<string> {
  // The chain end says why nothing started: the cap ran out of replacements, or every fallback is at its limit.
  const end = plan.capped
    ? `Usage limit: ${CHAIN_MAX} replacements in a row reached their limit. ${plan.session} waits for you`
    : `Usage limit: every fallback is at its limit. ${plan.session} waits for you`;
  const was = plan.blocked ? `${end}.` : `Usage limit: fallback did not start (${last}).`;
  const card = readCard(cfg, id);
  if (!card || !knownReset(card.resetsAt)) return was;
  const file = cardFile(cfg, id);
  const held = await withLock(file, async (): Promise<{ dueAt: number; card: CardWithPlan | null } | null> => {
    const current: CardWithPlan | null = readCard(cfg, id);
    if (!current || !knownReset(current.resetsAt) || current.plan?.done) return null;
    // A repeated report stores no second plan, but moves the reporting session's latest-report mark: the tick
    // continues the session unless the operator wrote after this report.
    if (current.plan) {
      writeJson(file, { ...current, plan: { ...current.plan, reported: { ...current.plan.reported, [plan.session]: now } } });
      return { dueAt: current.plan.dueAt, card: null };
    }
    const dueAt = planDueAt(current.resetsAt);
    writeJson(file, { ...current, plan: { dueAt, chosenAt: now, auto: true, reported: { [plan.session]: now } } });
    return { dueAt, card: current };
  });
  if (!held.locked || held.value === null) return was;
  // One message per session: this plan's sessions lose their older open plans on any other card.
  if (held.value.card) await cancelOtherPlans(cfg, held.value.card, now);
  const clock = resetDayClock(held.value.dueAt, now);
  return plan.blocked ? `${end} until ${clock}, then continues.` : `Usage limit: fallback did not start (${last}). Continues at ${clock}.`;
}
