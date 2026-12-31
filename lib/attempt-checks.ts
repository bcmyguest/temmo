// What Temmo keeps about the checks of a comparison: the project's commands, written by the operator, and each attempt's
// results. Both sit in Temmo's own state, never in the repo, where an attempt could change them.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CHECK_MAX, MAX_CHECKS, type AttemptChecks } from "../web/lib/compare.ts";
import { stripControl } from "./format.ts";
import { procStart, readJson, updateJson, writeJson } from "./store.ts";
import { THREAD_ID } from "./threads.ts";

type Dir = { stateDir: string; project: string };
/** Stored results: `box` is the sandbox that still has to be deleted, `by` the server process that runs them. */
export type StoredChecks = AttemptChecks & { box?: string; by?: string };
type Stored = { v: 1; thread: string; attempts: StoredChecks[] };

const FILE = /^(th_[a-f0-9]{16})\.json$/;
const SCRIPTS = ["lint", "typecheck", "test"];

const dirOf = (cfg: Dir) => join(cfg.stateDir, cfg.project, "comparison-checks");
const commandsFile = (cfg: Dir) => join(cfg.stateDir, cfg.project, "check-commands.json");
const self = `${process.pid}:${procStart(process.pid)}`;

function resultsFile(cfg: Dir, thread: string): string {
  if (!THREAD_ID.test(thread)) throw Object.assign(new Error("Invalid thread"), { status: 400 });
  return join(dirOf(cfg), `${thread}.json`);
}

/** The project's check commands in order; [] when the operator saved none. */
export function checkCommands(cfg: Dir): string[] {
  const read = readJson<{ commands?: unknown }>(commandsFile(cfg))?.commands;
  return Array.isArray(read) ? read.filter((command): command is string => typeof command === "string") : [];
}

export function saveCheckCommands(cfg: Dir, input: unknown): string[] {
  const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
  if (!Array.isArray(input) || !input.every((command) => typeof command === "string")) throw bad("The commands are not a list of lines");
  const commands = input.map((command) => stripControl(command).trim()).filter(Boolean);
  if (commands.some((command) => command.includes("\n"))) throw bad("Write one command per line");
  if (commands.length > MAX_CHECKS) throw bad(`Write at most ${MAX_CHECKS} commands`);
  if (commands.some((command) => command.length > CHECK_MAX)) throw bad(`A command is at most ${CHECK_MAX} characters`);
  writeJson(commandsFile(cfg), { v: 1, commands }, { indent: 2 });
  return commands;
}

/** Commands to offer for a package.json: its own lint, typecheck and test scripts after the install they need. Offered in a form, never run unasked. */
export function suggestedChecks(packageJson: string, locked: boolean): string[] {
  let scripts: unknown;
  try { scripts = (JSON.parse(packageJson) as { scripts?: unknown }).scripts; } catch { return []; }
  const own = SCRIPTS.filter((name) => typeof (scripts as { [name: string]: unknown } | null | undefined)?.[name] === "string");
  return own.length ? [locked ? "npm ci" : "npm install", ...own.map((name) => (name === "test" ? "npm test" : `npm run ${name}`))] : [];
}

export function readChecks(cfg: Dir, thread: string): StoredChecks[] {
  const read = readJson<Stored>(resultsFile(cfg, thread));
  return read?.v === 1 && Array.isArray(read.attempts) ? read.attempts : [];
}

/** Stores one attempt's checks in place of its earlier ones, stamped with this process while they run. */
export function writeChecks(cfg: Dir, thread: string, checks: StoredChecks): void {
  const { by: _by, ...rest } = checks;
  const row = checks.state === "done" && !checks.box ? rest : { ...rest, by: self };
  updateJson<Stored>(resultsFile(cfg, thread), (current) => ({ v: 1, thread, attempts: [...(current?.attempts ?? []).filter((item) => item.n !== checks.n), row].sort((a, b) => a.n - b.n) }));
}

/** Every stored check of a project, by thread. */
function storedThreads(cfg: Dir): string[] {
  try { return readdirSync(dirOf(cfg)).flatMap((file) => FILE.exec(file)?.[1] ?? []); } catch { return []; }
}

/** Whether the process that stamped a row is gone; without /proc only this process counts as alive. */
function abandoned({ by }: StoredChecks): boolean {
  if (!by || by === self) return !by;
  const [pid, start] = by.split(":");
  return String(procStart(Number(pid))) !== start;
}

/** Ends the checks a stopped server left behind: `remove` deletes a sandbox by its name, and a row keeps the name until that worked. */
export async function recoverChecks(cfg: Dir, remove: (name: string) => Promise<boolean>): Promise<void> {
  for (const thread of storedThreads(cfg)) for (const row of readChecks(cfg, thread)) {
    if ((row.state === "done" && !row.box) || !abandoned(row)) continue;
    const { box, ...rest } = row;
    const kept = box && !(await remove(box)) ? { box } : {};
    writeChecks(cfg, thread, { ...rest, ...kept, state: "done", ...(row.state === "done" ? {} : { reason: "Temmo restarted while they ran" }) });
  }
}

/** Removes the results of comparisons that are gone, except one that still names a sandbox to delete. */
export function sweepChecks(cfg: Dir, exists: (thread: string) => boolean): void {
  for (const thread of storedThreads(cfg)) if (!exists(thread) && !readChecks(cfg, thread).some((row) => row.box)) rmSync(resultsFile(cfg, thread), { force: true });
}
