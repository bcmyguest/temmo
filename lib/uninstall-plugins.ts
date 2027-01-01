/** Undoes the plugin half of `temmo setup`: only entries setup wrote, in each agent's own settings. */
import fs from "node:fs";
import path from "node:path";
import { OWN_HOOK, cursorPluginDest } from "./install-cursor.ts";
import { CODE_MCP_NAME, MCP_NAME, OPENCODE_PLUGIN_FILE, SHIM_MARK, opencodeConfigDir } from "./install-opencode.ts";
import { CODEX_FRAGMENT_BEGIN, CODEX_FRAGMENT_END } from "./setup.ts";
import type { Run, Which } from "./setup-services.ts";

type Env = NodeJS.ProcessEnv;
/** One thing uninstall removes: the line that names it, and the removal, which returns why it failed or "". */
export interface Step { what: string; remove: () => string | Promise<string> }
// oxlint-disable-next-line typescript/no-explicit-any -- user-edited JSON; only Temmo's own keys are read
type Json = Record<string, any>;
interface Machine { env: Env; home: string; share: string; run: Run; which: Which }

const read = (file: string): string => { try { return fs.readFileSync(file, "utf8"); } catch { return ""; } };
const json = (file: string): Json | null => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const attempt = (work: () => void): string => { try { work(); return ""; } catch (error) { return (error as Error).message; } };

// Writes beside the file and renames, so an agent never reads half a file; a symlinked settings file stays a link.
function replace(file: string, text: string): void {
  const target = fs.realpathSync(file);
  const tmp = `${target}.temmo-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: fs.statSync(target).mode & 0o777 });
  fs.renameSync(tmp, target);
}

/** Runs an agent's own removal commands; one that says the entry is already gone counts as done. */
function ownCli(bin: string, commands: string[][], { env, run, which }: Machine): string {
  if (!which(bin, env)) return `${bin} is not on PATH; put it back and run uninstall again`;
  const failed: string[] = [];
  for (const args of commands) {
    const r = run(bin, args, { env });
    if (r.code !== 0 && !/not (found|installed|configured)/i.test(r.stderr + r.stdout)) failed.push(`${bin} ${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  }
  return failed.join("; ");
}

function claude(m: Machine): Step[] {
  const plugins = path.join(m.env.CLAUDE_CONFIG_DIR || path.join(m.home, ".claude"), "plugins");
  // A marketplace the user added from elsewhere is theirs.
  if (!read(path.join(plugins, "known_marketplaces.json")).includes(path.join(m.share, "claude-plugin"))) return [];
  return [{ what: "Claude Code: the plugin temmo@temmo and the marketplace temmo", remove: () => ownCli("claude", [["plugin", "uninstall", "temmo@temmo"], ["plugin", "marketplace", "remove", "temmo"]], m) }];
}

/** A config.toml without the fragment setup manages. */
export function withoutFragment(text: string): string {
  const begin = text.indexOf(CODEX_FRAGMENT_BEGIN);
  const end = text.indexOf(CODEX_FRAGMENT_END);
  if (begin < 0 || end < begin) return text;
  const before = text.slice(0, begin).replace(/\n+$/, "\n");
  const after = text.slice(end + CODEX_FRAGMENT_END.length).replace(/^\n+/, "");
  return `${before === "\n" ? "" : before}${before.trim() && after ? "\n" : ""}${after}`;
}

function codex(m: Machine): Step[] {
  const steps: Step[] = [];
  // Setup writes the fragment under HOME, and Codex its own entries under CODEX_HOME.
  const mine = path.join(m.home, ".codex", "config.toml");
  const own = path.join(m.env.CODEX_HOME || path.join(m.home, ".codex"), "config.toml");
  if (/^\[marketplaces\.temmo\]/m.test(read(own)) && read(own).includes(path.join(m.share, "codex-plugin"))) {
    steps.push({ what: "Codex: the plugin temmo@temmo and the marketplace temmo", remove: () => ownCli("codex", [["plugin", "remove", "temmo@temmo"], ["plugin", "marketplace", "remove", "temmo"]], m) });
  }
  if (read(mine).includes(CODEX_FRAGMENT_BEGIN)) {
    steps.push({ what: `Codex: the block "TEMMO MANAGED CODEX CONFIG FRAGMENT" in ${mine}`, remove: () => attempt(() => replace(mine, withoutFragment(read(mine)))) });
  }
  return steps;
}

function cursor({ home }: Machine): Step[] {
  const steps: Step[] = [];
  const plugin = cursorPluginDest(home);
  if (fs.lstatSync(plugin, { throwIfNoEntry: false })) steps.push({ what: `Cursor: the plugin folder ${plugin}`, remove: () => attempt(() => fs.rmSync(plugin, { recursive: true })) });
  const file = path.join(home, ".cursor", "hooks.json");
  const ours = (hook: Json) => OWN_HOOK.test(hook?.command || "");
  if (Object.values<Json[]>(json(file)?.hooks ?? {}).some((list) => Array.isArray(list) && list.some(ours))) {
    steps.push({ what: `Cursor: Temmo's entries in ${file}`, remove: () => attempt(() => {
      const config = json(file) as Json;
      const hooks = Object.fromEntries(Object.entries<Json[]>(config.hooks).map(([event, list]) => [event, Array.isArray(list) ? list.filter((hook) => !ours(hook)) : list] as const).filter(([, list]) => !Array.isArray(list) || list.length));
      replace(file, `${JSON.stringify({ ...config, hooks }, null, 2)}\n`);
    }) });
  }
  return steps;
}

/** opencode.json without the servers and the skills path that setup wrote; everything else stays. */
export function withoutTemmo(config: Json): Json {
  const out = structuredClone(config);
  const folders = new Set<string>();
  for (const servers of [out.mcp?.servers, out.mcp]) {
    for (const [name, script] of [[MCP_NAME, "temmo-mcp.mjs"], [CODE_MCP_NAME, "temmo-code-mcp.mjs"]]) {
      const command = servers?.[name]?.command?.[1];
      if (typeof command !== "string" || path.basename(command) !== script) continue;
      folders.add(path.join(path.dirname(path.dirname(command)), "skills"));
      delete servers[name];
    }
  }
  const keep = (list: unknown[]) => list.filter((dir) => !folders.has(String(dir)));
  if (Array.isArray(out.skills)) out.skills = keep(out.skills);
  else if (Array.isArray(out.skills?.paths)) out.skills.paths = keep(out.skills.paths);
  const empty = (value: unknown) => typeof value === "object" && value !== null && !Object.keys(value).length;
  if (folders.size && empty(out.mcp?.servers)) delete out.mcp.servers;
  for (const key of ["mcp", "skills"]) if (folders.size && empty(out[key])) delete out[key];
  return out;
}

function opencode({ env, home }: Machine): Step[] {
  const steps: Step[] = [];
  const dir = opencodeConfigDir({ home, env });
  const plugin = path.join(dir, "plugins", OPENCODE_PLUGIN_FILE);
  if (read(plugin).startsWith(SHIM_MARK)) steps.push({ what: `OpenCode: the plugin ${plugin}`, remove: () => attempt(() => fs.rmSync(plugin)) });
  const file = path.join(dir, "opencode.json");
  const config = json(file);
  if (config && JSON.stringify(withoutTemmo(config)) !== JSON.stringify(config)) {
    steps.push({ what: `OpenCode: Temmo's MCP servers and skills folder in ${file}`, remove: () => attempt(() => replace(file, `${JSON.stringify(withoutTemmo(json(file) as Json), null, 2)}\n`)) });
  }
  return steps;
}

/** Every plugin entry setup wrote and that is still there. */
export const pluginSteps = (m: Machine): Step[] => [...claude(m), ...codex(m), ...cursor(m), ...opencode(m)];
