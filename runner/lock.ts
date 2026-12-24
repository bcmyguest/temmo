// Single-instance lock: a pid file beside the workflow log, replaced only when its process is gone.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const GUARD_WAIT_MS = 5_000;

const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const holder = (file: string): number => {
  try {
    return Number(readFileSync(file, "utf8").trim());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
};

/** Takes the lock at file; throws while another live runner holds it. Resolves to a release function. */
export function acquireLock(file: string): () => void {
  // SQLite's file lock ends with its process, so a guard left by a crash never blocks the next start.
  const guard = new DatabaseSync(`${file}.guard`, { timeout: GUARD_WAIT_MS });
  try {
    guard.exec("BEGIN EXCLUSIVE");
    const pid = holder(file);
    if (alive(pid)) throw new Error(`another runner holds ${file} (pid ${pid})`);
    writeFileSync(file, `${process.pid}\n`, { mode: 0o600 });
  } finally {
    guard.close();
  }
  return () => rmSync(file, { force: true });
}
