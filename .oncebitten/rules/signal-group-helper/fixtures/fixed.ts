import type { ChildProcess } from "node:child_process";
import { signalGroup } from "./process.ts";

/** Ends a terminal run and every process it started. */
export function stopRun(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (child.pid) signalGroup(child.pid, signal);
  child.kill(signal);
}
