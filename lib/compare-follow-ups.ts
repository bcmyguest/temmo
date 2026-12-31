// The operator's follow-ups to the attempts of a comparison, kept on its record (docs/threads.md "Compare attempts"): the
// reviewer weighs a change by what its agent was asked, and the Compare screen says when that was not the same for all.
import type { Attempt } from "./attempts.ts";
import { attemptRecord, changeComparison, readComparison } from "./comparison.ts";
import { parseEnvelope, type TransportEvent } from "./messaging.ts";
import type { Comparison } from "../web/lib/compare.ts";
import { listOwned, type SessionCfg } from "./sessions/registry.ts";

/** The attempt behind a session's address, also after a move to another model; the reviewer is none. */
function attemptAt(owned: ReturnType<typeof listOwned>, address: string): Attempt | undefined {
  return owned.map((item) => item.attempt as Attempt | undefined).find((attempt) => attempt && attempt.n > 0 && attemptRecord(owned, attempt)?.address === address);
}

/** Changes a comparison that is still there; its message is out already, so a failure here is logged and stops nothing. */
function keep(cfg: SessionCfg, thread: string, change: (saved: Comparison) => void): void {
  try { if (readComparison(cfg, thread)) changeComparison(cfg, thread, change); } catch (error) { console.error(`temmo compare: follow-up of ${thread}: ${(error as Error).message}`); }
}

/** Notes an operator message on the comparison whose attempts got a copy; `sent` are the published copies. */
export function noteFollowUp(cfg: SessionCfg, sent: TransportEvent[], text: string, at: number, image = false): void {
  const owned = listOwned(cfg);
  const copies = sent.flatMap((event) => {
    const envelope = parseEnvelope(event.message);
    const attempt = envelope?.toSession ? attemptAt(owned, `${envelope.to}#${envelope.toSession}`) : undefined;
    return attempt ? [{ of: attempt.of, n: attempt.n, id: String(event.id) }] : [];
  });
  for (const thread of new Set(copies.map((copy) => copy.of))) {
    keep(cfg, thread, (saved) => {
      // After the choice a message is ordinary work with the kept agent.
      if (!saved.kept) saved.followUps = [...(saved.followUps ?? []), { at, text, to: copies.filter((copy) => copy.of === thread).map(({ n, id }) => ({ n, id })), ...(image ? { image } : {}) }];
    });
  }
}

/** Follows a change to one copy that still waited in a session's queue: a cancelled one was never sent, an edited one is a follow-up of its own. */
export function changeFollowUp(cfg: SessionCfg, address: string, id: string, change: { body?: string; cancelled?: boolean }): void {
  const attempt = change.cancelled || change.body !== undefined ? attemptAt(listOwned(cfg), address) : undefined;
  if (!attempt) return;
  keep(cfg, attempt.of, (saved) => {
    saved.followUps = saved.followUps?.flatMap((item) => {
      const copy = item.to.find((to) => to.id === id);
      if (!copy) return [item];
      const others = item.to.filter((to) => to !== copy);
      return [...(others.length ? [{ ...item, to: others }] : []), ...(change.body === undefined ? [] : [{ ...item, text: change.body, to: [copy] }])];
    });
  });
}
