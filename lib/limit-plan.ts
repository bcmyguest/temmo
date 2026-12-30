// Wait-for-reset plans: the "Wait for reset" pick on a limit card records when each of the card's sessions
// continues by itself; the runner's limit-plan tick (lib/limit-plan-tick.ts) carries it out. The plan rides on
// the card's own JSON, so a runner restart finds it, a cancel removes it, and a card never sends twice.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { cardFile, readCard, resetClock, type Card } from "./limit-alert.ts";
import type { Cfg } from "./messaging.ts";
import { withLock } from "./state.ts";
import { writeJson } from "./store.ts";

// The plan fires one minute after its reset, so the reset has taken effect before a session is woken.
export const PLAN_DELAY_MS = 60_000;

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The reset's local clock with its weekday when it falls on another day than `now`: "Mon 14:01", the bare clock for today. */
export function resetDayClock(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  return at.toDateString() === new Date(now).toDateString() ? resetClock(resetsAt) : `${WEEKDAY[at.getDay()]} ${resetClock(resetsAt)}`;
}

/**
 * The plan a card carries. `reported` marks, per session address, when that session last reported a usage limit: a
 * repeated report moves the mark past an operator message, and the tick (lib/limit-plan-tick.ts) continues the
 * session unless the operator wrote after its latest report. A plan without the mark behaves as before.
 */
export interface LimitPlan { dueAt: number; chosenAt: number; sent?: Record<string, number>; canceled?: Record<string, number>; notified?: Record<string, number>; reported?: Record<string, number>; done?: boolean; auto?: boolean }
export type CardWithPlan = Card & { plan?: LimitPlan };
export interface LimitPlanView { at: number; clock: string }

// readCard and cardFile only read stateDir and project; the cast keeps them usable for both caller shapes.
type CardCfg = { stateDir: string; project: string };
const asCfg = (cfg: CardCfg) => cfg as Cfg;
const knownReset = (resetsAt: unknown): resetsAt is number => Number.isFinite(resetsAt);

/**
 * The card's "Wait for reset" description: a known reset time continues the session by itself, an unknown one leaves it
 * to the operator. With a `now` to compare against, a reset on another day carries its weekday: "Continues by itself at
 * Mon 14:01". The card message publishes with the card's own time, so its option shows the weekday when the reset
 * falls on another day than the card was published, and the bare clock otherwise.
 */
export function waitDescription(card: { resetsAt?: number | null }, now?: number): string {
  if (!knownReset(card.resetsAt)) return "You continue it yourself";
  const dueAt = card.resetsAt + PLAN_DELAY_MS;
  return `Continues by itself at ${now === undefined ? resetClock(dueAt) : resetDayClock(dueAt, now)}`;
}

/** When a card with this reset time should continue its sessions: one minute after the reset. */
export function planDueAt(resetsAt: number): number {
  return resetsAt + PLAN_DELAY_MS;
}
/**
 * Stores the wait-for-reset plan on a card: every session on it continues one minute after the reset. A card with an
 * unknown reset time gets no plan and stays as it is: the operator continues those sessions themselves. A plan already
 * done is never rewritten. A busy card lock is reported, not swallowed: the caller says the card is busy instead of
 * claiming a wait that was not stored.
 */
export async function planWait(cfg: Cfg, { id, now = Date.now() }: { id: string; now?: number }): Promise<{ busy: boolean }> {
  const card: CardWithPlan | null = readCard(asCfg(cfg), id);
  if (!card || !knownReset(card.resetsAt)) return { busy: false };
  const plan: LimitPlan = { dueAt: planDueAt(card.resetsAt), chosenAt: now };
  const held = await withLock(cardFile(asCfg(cfg), id), async (): Promise<CardWithPlan | undefined> => {
    const current: CardWithPlan | null = readCard(asCfg(cfg), id);
    if (!current || !knownReset(current.resetsAt) || current.plan?.done) return;
    const saved: CardWithPlan = { ...current, plan };
    writeJson(cardFile(asCfg(cfg), id), saved);
    return saved;
  });
  // One message per session: the sessions this plan covers lose their older open plans on any other card.
  if (held.locked && held.value) await cancelOtherPlans(asCfg(cfg), held.value, now);
  return { busy: !held.locked };
}

/**
 * One message per session: once a plan is stored on a card, every other card with an open plan covering one of the
 * card's sessions marks those sessions canceled, so a session continues once, from the newest plan. The stored card
 * keeps its own plan; a busy lock on another card is reported as busy, not guessed at.
 */
export async function cancelOtherPlans(cfg: CardCfg, card: CardWithPlan, now: number = Date.now()): Promise<{ removed: string[]; busy: boolean }> {
  const mine = new Set((card.sessions || []).map((member) => `${member.peer}#${member.session}`));
  const removed: string[] = [];
  let busy = false;
  for (const other of limitCards(cfg)) {
    if (other.id === card.id) continue;
    const plan = other.plan;
    if (!plan || plan.done) continue;
    const shared = (other.sessions || []).map((member) => `${member.peer}#${member.session}`).filter((address) => mine.has(address) && !plan.canceled?.[address]);
    if (!shared.length) continue;
    const held = await withLock(cardFile(asCfg(cfg), other.id), async (): Promise<string | null> => {
      const current: CardWithPlan | null = readCard(asCfg(cfg), other.id);
      if (!current?.plan || current.plan.done) return null;
      const canceled = { ...current.plan.canceled };
      let added = false;
      for (const address of shared) if (!canceled[address]) { canceled[address] = now; added = true; }
      if (!added) return null;
      writeJson(cardFile(asCfg(cfg), other.id), { ...current, plan: { ...current.plan, canceled } });
      return other.id;
    });
    if (!held.locked) busy = true;
    else if (held.value) removed.push(held.value);
  }
  return { removed, busy };
}

/**
 * A limit report the live alert already covers: it posts nothing — a repeated report stays silent — but moves the
 * reporting session's latest-report mark on every open plan covering it, so the tick still continues the session
 * when the operator wrote to it before this report. A session with no open plan is left alone.
 */
export async function noteRepeatedReport(cfg: CardCfg, address: string, now: number): Promise<{ status: "duplicate" }> {
  for (const card of limitCards(cfg)) {
    const plan = card.plan;
    if (!plan || plan.done || !(card.sessions || []).some((member) => `${member.peer}#${member.session}` === address)) continue;
    const file = cardFile(asCfg(cfg), card.id);
    await withLock(file, async () => {
      const current: CardWithPlan | null = readCard(asCfg(cfg), card.id);
      if (!current?.plan || current.plan.done) return;
      writeJson(file, { ...current, plan: { ...current.plan, reported: { ...current.plan.reported, [address]: now } } });
    });
  }
  return { status: "duplicate" };
}

/** Every limit card in a project's store; a card that cannot be read is left out. */
export function limitCards(cfg: CardCfg): CardWithPlan[] {
  let files: string[];
  try { files = readdirSync(join(cfg.stateDir, cfg.project, "limit-cards")); } catch { return []; }
  const cards: CardWithPlan[] = [];
  for (const file of files.sort()) {
    if (!file.endsWith(".json")) continue;
    const card: CardWithPlan | null = readCard(asCfg(cfg), file.slice(0, -".json".length));
    if (card) cards.push(card);
  }
  return cards;
}

/** The open plan that would continue one session's address, with the time and clock it fires at, or null. */
export function planView(cfg: CardCfg, address: string): LimitPlanView | null {
  const session = address.split("#")[1] ?? "";
  if (!session) return null;
  for (const card of limitCards(cfg)) {
    const plan = card.plan;
    if (!plan || plan.done || !Number.isFinite(plan.dueAt) || plan.canceled?.[address]) continue;
    if (!(card.sessions || []).some((member) => member.session === session)) continue;
    return { at: plan.dueAt, clock: resetClock(plan.dueAt) };
  }
  return null;
}

/**
 * Cancels one session's plan: every card holding an open plan for the address gets that session marked canceled, and the
 * other sessions on the card keep theirs. A card whose lock is busy is reported as busy, not guessed at.
 */
export async function cancelPlansFor(cfg: CardCfg, target: string, now: number = Date.now()): Promise<{ removed: string[]; busy: boolean }> {
  const removed: string[] = [];
  let busy = false;
  for (const card of limitCards(cfg)) {
    const plan = card.plan;
    if (!plan || plan.done || !(card.sessions || []).some((member) => `${member.peer}#${member.session}` === target)) continue;
    const held = await withLock(cardFile(asCfg(cfg), card.id), async () => {
      const current: CardWithPlan | null = readCard(asCfg(cfg), card.id);
      if (!current?.plan || current.plan.done || current.plan.canceled?.[target]) return null;
      const canceled = { ...current.plan.canceled, [target]: now };
      writeJson(cardFile(asCfg(cfg), card.id), { ...current, plan: { ...current.plan, canceled } });
      return card.id;
    });
    if (!held.locked) busy = true;
    else if (held.value) removed.push(card.id);
  }
  return { removed, busy };
}

/** A copy of the card without its plan: a card the operator skips gives up its continuation. */
export function dropPlan(card: CardWithPlan): Card {
  const next: CardWithPlan = { ...card };
  delete next.plan;
  return next;
}
