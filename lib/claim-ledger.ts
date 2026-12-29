/** Which sessions hold each sandbox, and the /sandbox/work folder each one owns; the sandbox goes with the last claim. */
export type ClaimLedger = {
  /** workdir is the basename of the session's folder under WORK; a later claim by the same id without one keeps it. */
  claim(name: string, id: string, workdir?: string): void;
  holds(name: string, id: string): boolean;
  /** true when this dropped the last claim */
  drop(name: string, id: string): boolean;
  /** The WORK folders the live claims on a sandbox own. */
  workdirs(name: string): Set<string>;
};

export function createClaimLedger(): ClaimLedger {
  const claims = new Map<string, Map<string, string>>();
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
  };
}
