/** Which sessions hold each sandbox, and the /sandbox/work folder each one owns; the sandbox goes with the last claim. */
import { setTimeout as delay } from "node:timers/promises";
import { WORK } from "./sandbox.ts";

const WAIT_MS = 120_000;
const POLL_MS = 50;

export type ClaimLedger = {
  /** workdir is the basename of the session's folder under WORK; a later claim by the same id without one keeps it. */
  claim(name: string, id: string, workdir?: string): void;
  holds(name: string, id: string): boolean;
  /** true when this dropped the last claim */
  drop(name: string, id: string): boolean;
  /** The WORK folders the live claims on a sandbox own. */
  workdirs(name: string): Set<string>;
  /** Holds a folder name while its copy is deleted, so an open that stages it waits (waitForWorkFree). */
  reserve(name: string, workdir: string): void;
  /** Lifts a reservation taken by reserve. */
  unreserve(name: string, workdir: string): void;
  /** Runs a delete with its folder name reserved; an empty name reserves nothing. */
  reserving<T>(name: string, workdir: string, run: () => Promise<T>): Promise<T>;
  /** true while a delete holds this folder name. */
  reserved(name: string, workdir: string): boolean;
};

export function createClaimLedger(): ClaimLedger {
  const claims = new Map<string, Map<string, string>>();
  const deleting = new Map<string, Set<string>>();
  const ledger: ClaimLedger = {
    claim(name, id, workdir) {
      const held = claims.get(name) ?? new Map<string, string>();
      held.set(id, workdir || held.get(id) || "");
      claims.set(name, held);
    },
    holds: (name, id) => claims.get(name)?.has(id) === true,
    drop(name, id) {
      const held = claims.get(name);
      if (!held?.delete(id)) return false;
      if (held.size) return false;
      claims.delete(name);
      return true;
    },
    workdirs: (name) => new Set([...(claims.get(name)?.values() ?? [])].filter(Boolean)),
    reserve(name, workdir) {
      const held = deleting.get(name) ?? new Set<string>();
      held.add(workdir);
      deleting.set(name, held);
    },
    unreserve(name, workdir) {
      const held = deleting.get(name);
      if (!held?.delete(workdir)) return;
      if (!held.size) deleting.delete(name);
    },
    async reserving(name, workdir, run) {
      if (!workdir) return run();
      ledger.reserve(name, workdir);
      try { return await run(); } finally { ledger.unreserve(name, workdir); }
    },
    reserved: (name, workdir) => deleting.get(name)?.has(workdir) === true,
  };
  return ledger;
}

/** Waits until no delete holds the folder name, so an open does not stage into a folder that is going; throws past waitMs. */
export async function waitForWorkFree(a: { ledger: ClaimLedger; name: string; work: string; waitMs?: number; pollMs?: number }): Promise<void> {
  const deadline = Date.now() + (a.waitMs ?? WAIT_MS);
  while (a.ledger.reserved(a.name, a.work)) {
    if (Date.now() >= deadline) throw new Error(`${WORK}/${a.work} in ${a.name} is still being deleted`);
    await delay(a.pollMs ?? POLL_MS);
  }
}
