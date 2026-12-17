import type { ChildProcess } from "node:child_process";

/** Ends a terminal run and every process it started. */
export function stopRun(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  const pid = child.pid;
  try { if (pid) process.kill(-pid, signal); } catch { /* the group already exited */ }
  child.kill(signal);
}
