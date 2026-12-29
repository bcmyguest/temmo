/** Which sessions hold each sandbox, and the /sandbox/work folder each one owns; the sandbox goes with the last claim. A folder name a delete holds is reserved until the delete ends. */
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
  /** true while a delete holds this folder name. */
  reserved(name: string, workdir: string): boolean;
};

export function createClaimLedger(): ClaimLedger {
  const claims = new Map<string, Map<string, string>>();
  const deleting = new Map<string, Set<string>>();
  return {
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
    reserved: (name, workdir) => deleting.get(name)?.has(workdir) === true,
  };
}
