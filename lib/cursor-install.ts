/**
 * Finds the real Cursor CLI install. Another tool may own the `agent` and `cursor-agent` names on PATH, so a name
 * counts only when it links to a launcher with Cursor's bundled `node` beside it, as each version folder holds.
 */
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { findExecutable } from "./sessions/scope.ts";

type Env = Record<string, string | undefined>;
/** `tree` is the version folder to upload; `problem` says why there is none when a name on PATH is something else's. */
export type CursorInstall = { tree: string; problem: string };

// Cursor renamed its CLI to `agent`; `cursor-agent` is kept as the fallback for installs that predate it.
export const CURSOR_BINARIES: readonly string[] = ["agent", "cursor-agent"];
const VERSION_DATE = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?!\d)/;
const INSTALL_FIX = "Install the Cursor CLI (https://cursor.com/install)";

const real = (file: string): string => { try { return realpathSync(file); } catch { return ""; } };
const versionsDir = (home: string): string => join(home, ".local", "share", "cursor-agent", "versions");
const launcherIn = (dir: string): string => CURSOR_BINARIES.map((name) => join(dir, name)).find((file) => findExecutable(file)) ?? "";

/** The version folder a Cursor binary (a name on `path`, or a file) lives in; "" when the file behind it is no Cursor launcher. */
export function treeOf(bin: string, path = ""): string {
  const file = bin && real(bin.includes("/") ? bin : findExecutable(bin, path));
  return file && CURSOR_BINARIES.includes(basename(file)) && existsSync(join(dirname(file), "node")) ? dirname(file) : "";
}

// Whether a file is a link to another place; a linked parent folder (/bin -> /usr/bin) does not make it one.
function isLink(file: string): boolean {
  const target = real(file);
  return target !== "" && target !== join(real(dirname(file)), basename(file));
}

/** "" unless `file` is a Cursor name linked to something that is not Cursor; then what it is and the fix. */
export function foreignCursor(file: string): string {
  if (!isAbsolute(file) || !CURSOR_BINARIES.includes(basename(file)) || !isLink(file) || treeOf(file)) return "";
  return `${basename(file)} on PATH belongs to something else: ${file} runs ${real(file)}, not Cursor. ${INSTALL_FIX}`;
}

// A version folder's day as yyyymmdd, from its name or else its mtime, then the mtime for two builds of one day.
function age(dir: string): [day: number, at: number] {
  const at = statSync(dir).mtimeMs;
  const named = VERSION_DATE.exec(basename(dir));
  const [y, m, d] = named ? named.slice(1).map(Number) : [new Date(at).getUTCFullYear(), new Date(at).getUTCMonth() + 1, new Date(at).getUTCDate()];
  return [y * 10_000 + m * 100 + d, at];
}

/** The launcher in the newest complete version folder under `home`, or "". Dot folders are Cursor's unfinished downloads. */
export function newestCursor(home: string): string {
  let names: string[];
  try { names = readdirSync(versionsDir(home)); } catch { return ""; }
  const dirs = names.filter((name) => !name.startsWith(".")).map((name) => join(versionsDir(home), name)).filter((dir) => treeOf(launcherIn(dir)));
  const [newest] = dirs.map((dir) => ({ dir, age: age(dir) })).sort((a, b) => b.age[0] - a.age[0] || b.age[1] - a.age[1]);
  return newest ? launcherIn(newest.dir) : "";
}

/** The install a sandbox uploads: TEMMO_CURSOR_TREE, else TEMMO_CURSOR_BIN's, else the one PATH links to, else the newest. */
export function cursorInstall({ env = {}, path = env.PATH ?? "", home = env.HOME || homedir() }: { env?: Env; path?: string; home?: string }): CursorInstall {
  if (env.TEMMO_CURSOR_TREE) return { tree: env.TEMMO_CURSOR_TREE, problem: "" };
  if (env.TEMMO_CURSOR_BIN) return { tree: treeOf(env.TEMMO_CURSOR_BIN, path), problem: "" };
  const found = path.split(delimiter).filter((dir) => isAbsolute(dir)).flatMap((dir) => CURSOR_BINARIES.map((name) => findExecutable(join(dir, name)))).filter(Boolean);
  const linked = found.find((file) => isLink(file) && treeOf(file));
  const tree = linked ? treeOf(linked) : treeOf(newestCursor(home));
  const foreign = tree ? [] : found.filter(foreignCursor);
  const named = foreign.find((file) => basename(file) === "cursor-agent") ?? foreign[0];
  return { tree, problem: named ? `${foreignCursor(named)}, or set TEMMO_CURSOR_TREE to its version folder; none is under ${versionsDir(home)}` : "" };
}
