// The auto-compact window a Claude session runs with, from its settings files and environment. Rules and sources: docs/phone-ui.md#compaction-limit.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLAUDE_LEAN_SETTINGS } from "./builder/policy.ts";
import { claudeConfigDir } from "./claude-socket.ts";
import { gitRoot } from "./config.ts";
import { claudeModelName } from "./model-windows.ts";
import { readJson } from "./store.ts";
import { COMPACT_ENV, type ClaudeLaunch } from "./usage.ts";

type Obj = Record<string, unknown>;
/** The compaction keys of one settings level; nothing else of a settings file is kept in memory. */
interface Level { enabled?: boolean; window?: number; models: Record<string, number | "auto">; env: Record<string, string> }

const WINDOW_MIN = 100_000;
const MANAGED_DIR = "/etc/claude-code";
const CACHE_MAX = 1000;
const EMPTY: Level = { models: {}, env: {} };

const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const tokenWindow = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= WINDOW_MIN ? value as number : undefined;

function levelOf(settings: unknown): Level {
  const { autoCompactEnabled, autoCompactWindow, modelSettings, env } = object(settings);
  const window = tokenWindow(autoCompactWindow);
  const models = Object.entries(object(modelSettings)).flatMap(([name, entry]) => {
    const own = object(entry).autoCompactWindow;
    const value = own === "auto" ? own : tokenWindow(own);
    return value === undefined ? [] : [[claudeModelName(name), value] as const];
  });
  return {
    ...(typeof autoCompactEnabled === "boolean" ? { enabled: autoCompactEnabled } : {}),
    ...(window === undefined ? {} : { window }),
    models: Object.fromEntries(models),
    env: Object.fromEntries(Object.values(COMPACT_ENV).flatMap(name => typeof object(env)[name] === "string" ? [[name, object(env)[name] as string]] : [])),
  };
}

const cache = new Map<string, { stamp: string; value: unknown }>();

// The value read from path, read again only when its inode, size or change time differs; fallback when it is missing or broken.
function cached<T>(path: string, read: (path: string) => T, fallback: T): T {
  let stamp: string;
  try {
    const st = statSync(path);
    stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { return fallback; }
  const known = cache.get(path);
  if (known?.stamp === stamp) return known.value as T;
  let value = fallback;
  try { value = read(path); } catch { /* broken or unreadable: no setting */ }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(path, { stamp, value });
  return value;
}

const readLevel = (path: string) => cached(path, file => levelOf(readJson(file)), EMPTY);
const dropIns = (dir: string) => cached(dir, path => readdirSync(path).filter(name => name.endsWith(".json") && !name.startsWith(".")).sort(), [] as string[]);

// managed-settings.json, then each drop-in in name order; a later file's value replaces an earlier one's.
function managedLevel(dir: string): Level {
  const parts = join(dir, "managed-settings.d");
  return [join(dir, "managed-settings.json"), ...dropIns(parts).map(name => join(parts, name))].map(readLevel)
    .reduce((all, next) => Object.assign(all, next, { models: Object.assign(all.models, next.models), env: Object.assign(all.env, next.env) }), { models: {}, env: {} } as Level);
}

// The project local files: the repository root's, or the folder's own outside a repository, then one an older version left in the folder.
function localFiles(folder: string, home: string): string[] {
  const root = cached(folder, gitRoot, "");
  const file = (dir: string) => join(dir, ".claude", "settings.local.json");
  return root && root !== home && root !== folder ? [file(root), file(folder)] : [file(folder)];
}

// The variable's window: k and M suffixes, 100k as the minimum; null when Claude Code ignores the value.
function variableWindow(value: string | undefined): number | null {
  const [, digits, unit] = /^\s*(\d+(?:\.\d+)?)([km]?)\s*$/i.exec(value ?? "") ?? [];
  const tokens = Math.floor(Number(digits) * ({ k: 1_000, m: 1_000_000 }[unit?.toLowerCase()] ?? 1));
  return tokens > 0 ? Math.max(WINDOW_MIN, tokens) : null;
}

/**
 * The auto-compact window configured for a Claude session, uncapped; null with auto-compact off or no window set.
 * A sandboxed session has the settings temmo passes it and its checkout's shared project file, never the host's other files.
 */
export function claudeCompactWindow({ folder, model, sandbox = false, launch = {}, env = process.env, managedDir = MANAGED_DIR }: {
  folder: string; model: string; sandbox?: boolean; launch?: ClaudeLaunch; env?: NodeJS.ProcessEnv; managedDir?: string;
}): number | null {
  const cwd = (!sandbox && launch.projectDir) || folder;
  const project = cwd ? [readLevel(join(cwd, ".claude", "settings.json"))] : [];
  // Highest precedence first.
  const levels = sandbox ? [levelOf(CLAUDE_LEAN_SETTINGS), ...project] : [
    managedLevel(managedDir),
    ...(cwd ? localFiles(cwd, env.HOME || homedir()).map(readLevel) : []),
    ...project,
    readLevel(join(launch.configDir || claudeConfigDir(env), "settings.json")),
  ];
  // A settings file's env value replaces the one the session was started with.
  const variable = (name: string) => levels.find(level => name in level.env)?.env[name] ?? launch.env?.[name];
  if ([COMPACT_ENV.autoOff, COMPACT_ENV.off].some(name => variable(name) === "1")) return null;
  if (levels.find(level => level.enabled !== undefined)?.enabled === false) return null;
  const forced = variableWindow(variable(COMPACT_ENV.window));
  if (forced !== null) return forced;
  const name = claudeModelName(model);
  const set = levels.map(level => Object.hasOwn(level.models, name) ? level.models[name] : level.window).find(value => value !== undefined);
  return typeof set === "number" ? set : null;
}
