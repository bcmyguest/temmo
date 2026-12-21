// Every `npm run build` publishes a new directory under web/.next-builds and repoints `current`; nothing removed the old
// ones, so the folder grew without limit (7.8 GB over 70 builds on 2026-12-20). This prunes the ones nothing can still
// be serving.
//
// What keeps a build alive:
//   - `current`, which a server started now would resolve;
//   - any build a running process has open, found by reading /proc (Linux), since a server pins its distDir at startup
//     and keeps serving it after a rebuild moves `current` on;
//   - the newest KEEP builds regardless, so a deploy that has not restarted yet still has its predecessor.
// A build directory with no BUILD_ID is a build that failed part-way; the build script removes its own, and any left by
// a killed process is stale by definition.
import { readdirSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import path from "node:path";

/** How many builds to keep beyond the live ones, newest first. */
export const KEEP = 3;

const BUILD_NAME = /^build-[A-Za-z0-9]+$/;

/** The build names present under `builds`, newest first by mtime. */
export function listBuilds(builds: string): string[] {
  let entries;
  try {
    entries = readdirSync(builds, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && BUILD_NAME.test(entry.name))
    .map((entry) => ({ name: entry.name, at: statSync(path.join(builds, entry.name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map((entry) => entry.name);
}

/** The build `current` names, or "" when there is no readable pointer. */
export function currentBuild(builds: string): string {
  try {
    const name = readFileSync(path.join(builds, "current"), "utf8").trim();
    return BUILD_NAME.test(name) ? name : "";
  } catch {
    return "";
  }
}

/**
 * The builds a running server is serving, decided from each server process's start time.
 *
 * A server resolves `current` once, at startup (web/next.config.mjs pins distDir at PHASE_PRODUCTION_SERVER), so the
 * build it serves is the newest build that existed when it started. Reading the files a process holds does not work:
 * Next rewrites its own cmdline to `next-server (v16.4.6)` and keeps no open file in the build directory (measured
 * 2026-12-20 on the live temmo-ui), so there is nothing to find.
 *
 * Linux sets /proc/<pid>'s mtime to the process start time. Returns an empty set where /proc is unavailable.
 */
export function buildsInUse(builds: string, { proc = "/proc", pids }: { proc?: string; pids?: string[] } = {}): Set<string> {
  const used = new Set<string>();
  const all = listBuilds(builds).map((name) => ({ name, at: statSync(path.join(builds, name)).mtimeMs }));
  if (!all.length) return used;
  const root = path.dirname(path.dirname(builds));
  let candidates;
  try {
    candidates = pids ?? readdirSync(proc).filter((name) => /^\d+$/.test(name));
  } catch {
    return used;
  }
  for (const pid of candidates) {
    let started;
    let cmdline;
    try {
      cmdline = readFileSync(`${proc}/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
      // A Next server titles itself next-server; anything else cannot be serving this build.
      if (!/next-server|next[ /]start|next\.js/.test(cmdline)) continue;
      started = statSync(`${proc}/${pid}`).mtimeMs;
    } catch {
      continue;
    }
    // Only a server running out of this checkout can serve this checkout's builds.
    let cwd = "";
    try {
      cwd = readlinkSync(`${proc}/${pid}/cwd`);
    } catch {
      continue;
    }
    if (!cwd.startsWith(root)) continue;
    // The build it resolved is the newest one that existed when it started.
    const served = all.find((build) => build.at <= started);
    if (served) used.add(served.name);
  }
  return used;
}

/**
 * Removes the builds nothing can be serving. Returns {removed, kept, bytes}: `kept` names what survives and why it is
 * there is not reported, only the set, so a caller can log one line.
 */
export function pruneBuilds(
  builds: string,
  { keep = KEEP, inUse = buildsInUse, log = (_line: string) => {} }: { keep?: number; inUse?: (builds: string) => Set<string>; log?: (line: string) => void } = {}
) {
  const builds_ = listBuilds(builds);
  if (!builds_.length) return { removed: [], kept: [], bytes: 0 };
  const current = currentBuild(builds);
  const live = inUse(builds);
  // Newest first: the first `keep` entries stay whatever else is true, so a restart mid-deploy still finds its build.
  const protectedNames = new Set([current, ...live, ...builds_.slice(0, keep)].filter(Boolean));
  const removed = [];
  let bytes = 0;
  for (const name of builds_) {
    if (protectedNames.has(name)) continue;
    const dir = path.join(builds, name);
    try {
      bytes += sizeOf(dir);
      rmSync(dir, { recursive: true, force: true });
      removed.push(name);
      log(`removed ${name}`);
    } catch (error) {
      log(`could not remove ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { removed, kept: [...protectedNames], bytes };
}

/** Bytes under `dir`, for reporting what a prune reclaimed; a failure counts as zero. */
function sizeOf(dir: string): number {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += sizeOf(full);
    else {
      try {
        total += statSync(full).size;
      } catch {
        // A file that vanished mid-walk adds nothing.
      }
    }
  }
  return total;
}

/** "7.8 GB" for a byte count, so a log line reads in units the operator thinks in. */
export function humanBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
