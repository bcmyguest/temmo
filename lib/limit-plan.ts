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

export interface LimitPlan { dueAt: number; chosenAt: number; sent?: Record<string, number>; canceled?: Record<string, number>; notified?: Record<string, number>; done?: boolean; auto?: boolean }
export type CardWithPlan = Card & { plan?: LimitPlan };
export interface LimitPlanView { at: number; clock: string }

// readCard and cardFile only read stateDir and project; the cast keeps them usable for both caller shapes.
type CardCfg = { stateDir: string; project: string };
const asCfg = (cfg: CardCfg) => cfg as Cfg;
const knownReset = (resetsAt: unknown): resetsAt is number => Number.isFinite(resetsAt);

/** The card's "Wait for reset" description: a known reset time continues the session by itself, an unknown one leaves it to the operator. */
export function waitDescription(card: { resetsAt?: number | null }): string {
  return knownReset(card.resetsAt) ? `Continues by itself at ${resetClock(card.resetsAt + PLAN_DELAY_MS)}` : "You continue it yourself";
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
  const held = await withLock(cardFile(asCfg(cfg), id), async () => {
    const current: CardWithPlan | null = readCard(asCfg(cfg), id);
    if (!current || !knownReset(current.resetsAt) || current.plan?.done) return;
    writeJson(cardFile(asCfg(cfg), id), { ...current, plan });
  });
  return { busy: !held.locked };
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
