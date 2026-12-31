// Attempts at one task never read each other (docs/threads.md "Compare attempts"). A session's env names its attempt,
// every message it sends carries that name, and the readers drop a message that names another attempt at the same task.

/** The attempt a session is, as `th_<16 hex>:<n>`; the runner sets it. */
export const ATTEMPT_ENV = "TEMMO_ATTEMPT";
const STAMP = /^(th_[a-f0-9]{16}):([1-9])$/;

/** The env a session of this attempt gets; empty for any other session. */
export const attemptEnv = (attempt?: { of: string; n: number }): Record<string, string> => (attempt ? { [ATTEMPT_ENV]: `${attempt.of}:${attempt.n}` } : {});

/** The attempt this process works for, from its env: a field for its config, empty when it is none. */
export function attemptOf(env: Record<string, string | undefined>): { attempt?: string } {
  const stamp = env[ATTEMPT_ENV] ?? "";
  return STAMP.test(stamp) ? { attempt: stamp } : {};
}

/** True when a message comes from another attempt at the reader's own task. */
export function fromSibling(reader: { attempt?: string }, message: { [field: string]: unknown } | null | undefined): boolean {
  const mine = STAMP.exec(reader.attempt ?? "");
  const theirs = typeof message?.attempt === "string" ? STAMP.exec(message.attempt) : null;
  return Boolean(mine && theirs && mine[1] === theirs[1] && mine[2] !== theirs[2]);
}
