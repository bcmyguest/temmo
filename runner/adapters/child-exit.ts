// Under the unit's KillMode=mixed systemd kills whatever is left when the runner exits, so an adapter's shutdown waits here:
// an `openshell sandbox exec` client that got SIGTERM needs a moment to stop its remote command.
import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const EXIT_WAIT_MS = 5_000;

/** Resolves once every child has exited, or after EXIT_WAIT_MS. */
export async function childExits(children: (ChildProcess | null | undefined)[]): Promise<void> {
  const left = children.flatMap((child) => (child?.pid && child.exitCode === null && child.signalCode === null ? [child] : []));
  if (!left.length) return;
  const cap = new AbortController();
  await Promise.race([
    Promise.all(left.map((child) => new Promise<void>((resolve) => { child.once("exit", () => resolve()); }))),
    delay(EXIT_WAIT_MS, undefined, { signal: cap.signal }).catch(() => {}),
  ]);
  cap.abort();
}
