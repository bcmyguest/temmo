// The limit chain: the replacements a usage limit started, read back from the cards. A chosen card stores
// `replacedBy`, the sessions it started, so the card whose `replacedBy` names a session is its parent, and so on
// back to the first session that stopped. The chain says which harness:model hit a limit before and when each
// may be tried again, so an automatic replacement never restarts a session that is still limited.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "./store.ts";
import type { Cfg } from "./messaging.ts";
import type { Card } from "./limit-alert.ts";

// A limit with no reset time stays open for this long after its first alert.
export const UNKNOWN_RESET_MS = 5 * 3600_000;
// One chain gets at most this many automatic replacements, whatever the replacement list says.
export const CHAIN_MAX = 3;
// Claude's and Codex's limit belongs to the account: every model of these harnesses is limited together.
const ACCOUNT_HARNESSES = new Set(["claude", "codex"]);

/** One harness:model the chain hit at a limit, with the time (ms) it may be tried again. */
export interface ChainEntry { harness: string; model: string; retryAt: number }
/** The chain back from one session: every limit it and its replacements hit, and how many replacements ran. */
export interface Chain { entries: ChainEntry[]; replacements: number }
/** A replacement option as stored on a card. */
export interface Option { label: string; harness: string; model: string }

const address = (member: unknown): string => {
  const m = member as { peer?: unknown; session?: unknown } | null;
  return m && typeof m.peer === "string" && typeof m.session === "string" ? `${m.peer}#${m.session}` : "";
};

/** When a card's limit may be tried again: its reset, or 5 hours after the report when the reset is unknown. */
export function retryAtOf(card: { resetsAt?: unknown; at?: unknown }, now: number): number {
  const resetsAt = card.resetsAt;
  if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) return resetsAt;
  const at = card.at;
  return (typeof at === "number" && Number.isFinite(at) ? at : now) + UNKNOWN_RESET_MS;
}

/**
 * The model a card's session ran as: its own model, or — real OpenCode cards store none — the model of the option
 * that started it, read from the starter card's `chosen` label (`harness:model`). No starter card, or a label
 * without that shape, leaves the model empty.
 */
function modelOf(card: Card, cards: Card[]): string {
  if (card.model) return card.model;
  const members = new Set((Array.isArray(card.sessions) ? card.sessions : []).map(address).filter(Boolean));
  const starter = cards.find((other) => other && Array.isArray(other.replacedBy) && other.replacedBy.some((s) => members.has(s)));
  const chosen = starter?.chosen ?? "";
  const at = chosen.indexOf(":");
  return at > 0 ? chosen.slice(at + 1) : "";
}

/**
 * Every limit in the session's chain, oldest report first: the session's own limit, then the limit each parent
 * card recorded, walking `replacedBy` back. `cards` are the project's cards, read once by the caller. A cycle in
 * the cards ends the walk; a missing, damaged or half-written card is skipped, not followed.
 */
export function walkChain(session: string, cards: Card[], now: number): Chain {
  const entries: ChainEntry[] = [];
  const seenSessions = new Set([session]);
  const seenCards = new Set<string>();
  let replacements = 0;
  let frontier = [session];
  while (frontier.length) {
    const next: string[] = [];
    for (const current of frontier) {
      const own = cards.find((card) => card && Array.isArray(card.sessions) && card.sessions.some((m) => address(m) === current) && !seenCards.has(card.id));
      if (own) {
        seenCards.add(own.id);
        entries.push({ harness: own.harness, model: modelOf(own, cards), retryAt: retryAtOf(own, now) });
      }
      const parent = cards.find((card) => card && Array.isArray(card.replacedBy) && card.replacedBy.includes(current) && !seenCards.has(card.id));
      if (parent) {
        seenCards.add(parent.id);
        entries.push({ harness: parent.harness, model: modelOf(parent, cards), retryAt: retryAtOf(parent, now) });
        replacements += 1;
        if (Array.isArray(parent.sessions)) for (const member of parent.sessions) {
          const from = address(member);
          if (from && !seenSessions.has(from)) { seenSessions.add(from); next.push(from); }
        }
      }
    }
    frontier = next;
  }
  return { entries, replacements };
}
/** Whether an entry limits the option: an account-harness entry limits every model of its harness, else the same model only. */
const limitsOption = (entry: ChainEntry, option: { harness: string; model: string }): boolean =>
  entry.harness !== option.harness ? false : ACCOUNT_HARNESSES.has(option.harness) || entry.model === option.model;

/** True when the chain says the option is still limited: a matching entry whose retry time has not passed. */
export function isLimited(chain: Chain, option: { harness: string; model: string }, now: number): boolean {
  return chain.entries.some((entry) => entry.retryAt > now && limitsOption(entry, option));
}

/** The plan for a session's automatic replacements: the options worth trying, and when nothing can start, why and until when. */
export interface AutoPlan { session: string; open: Option[]; blocked: boolean; until: number }

/**
 * The options startAuto may try: a replacement the chain says is still limited is skipped, and once the chain
 * already ran CHAIN_MAX automatic replacements nothing is tried. `blocked` is set when no option is left because
 * of limits or the cap; `until` is the time the chain end lifts (the latest reset among the skipped options;
 * a cap never lifts).
 */
export function autoPlan(chain: Chain, options: readonly Option[], now: number): Omit<AutoPlan, "session"> {
  const capped = chain.replacements >= CHAIN_MAX;
  const open = capped ? [] : options.filter((option) => !isLimited(chain, option, now));
  const limited = options.filter((option) => isLimited(chain, option, now));
  const blocked = !open.length && (capped || limited.length > 0);
  const until = capped || !limited.length ? Number.MAX_SAFE_INTEGER
    : Math.min(...limited.map((option) => Math.max(...chain.entries.filter((entry) => entry.retryAt > now && limitsOption(entry, option)).map((entry) => entry.retryAt))));
  return { open, blocked, until };
}

/** The plan chainPlan builds: autoPlan's answer plus whether the cap, not a limit, is what blocks the chain. */
export interface ChainPlan extends AutoPlan { capped: boolean }

/** The plan for a session's automatic replacements, walking its chain over the project's cards read once. */
export function chainPlan(cfg: Cfg, options: readonly Option[], now: number): ChainPlan {
  const session = `${cfg.peer}#${cfg.session}`;
  const chain = walkChain(session, projectCards(cfg), now);
  return { session, capped: chain.replacements >= CHAIN_MAX, ...autoPlan(chain, options, now) };
}

/** The project's limit cards, read once: a missing directory or a damaged file is skipped, not fatal. */
export function projectCards(cfg: Cfg): Card[] {
  const dir = join(cfg.stateDir, cfg.project, "limit-cards");
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".json")).flatMap((name) => {
      try {
        const card = JSON.parse(readFileSync(join(dir, name), "utf8")) as Card;
        return card && typeof card === "object" ? [card] : [];
      } catch { return []; }
    });
  } catch { return []; }
}

const chainEndedFile = (cfg: Cfg): string => join(cfg.stateDir, cfg.project, "limit-chain-ended.json");

/**
 * Claims this chain end for the session, so the chain-end line goes out once per chain end
 * and not once per report: true when the line may be posted now (no live claim, or the claimed limits have reset),
 * recording the claim with `until`, the time the last blocking limit resets.
 */
export function claimChainEnd(cfg: Cfg, session: string, until: number, now: number): boolean {
  const file = chainEndedFile(cfg);
  const marks = readJson<Record<string, { until?: unknown }>>(file) ?? {};
  const prior = marks[session]?.until;
  if (typeof prior === "number" && Number.isFinite(prior) && prior > now) return false;
  writeJson(file, { ...marks, [session]: { at: now, until } });
  return true;
}
