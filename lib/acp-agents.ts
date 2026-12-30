// The operator's registry of ACP agents: <config dir>/acp-agents.json names each agent's command. Read-only here; no temmo code writes it.
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { appDir } from "./names.ts";

export interface AcpAgent { name: string; label: string; command: string; args: string[]; env: Record<string, string>; mode?: string; asks?: false }
/** What the registry holds: the agents, and one line per refused entry or refused file. */
export interface AcpAgentsRead { agents: AcpAgent[]; problems: string[] }

export const ACP_AGENTS_FILE = "acp-agents.json";
export const BUILT_IN_HARNESSES: readonly string[] = ["claude", "codex", "cursor", "opencode", "pi"];
// Words an address or a peer list already uses; an agent named one would shadow it.
export const RESERVED_NAMES: readonly string[] = ["acp", "all", "operator", "runner", "other"];
// The harness name of an agent: it is the address prefix (`gemini#ab12cd34`) and the peer name.
export const ACP_AGENT_NAME = /^[a-z][a-z0-9-]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_AGENTS = 32;
const MAX_ARGS = 64;
const MAX_TEXT = 4096;

type Raw = Record<string, unknown>;

/** The registry file: $XDG_CONFIG_HOME/temmo/acp-agents.json. */
export function acpAgentsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(appDir("config", env), ACP_AGENTS_FILE);
}

// Why this path may not name commands to run: it must be the runner user's own and writable by nobody else.
function unsafe(file: string, kind: "file" | "directory", uid: number | undefined): string {
  const st = lstatSync(file);
  if (st.isSymbolicLink()) return `${file} is a symlink`;
  if (kind === "file" ? !st.isFile() : !st.isDirectory()) return `${file} is not a ${kind}`;
  if (uid !== undefined && st.uid !== uid) return `${file} is not owned by the runner's user`;
  if (st.mode & 0o022) return `${file} is writable by group or others`;
  return "";
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT && !value.includes("\0");

// One entry as an agent, or the reason it is refused.
function parseAgent(raw: unknown, taken: Set<string>): AcpAgent | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "an agent must be an object";
  const entry = raw as Raw;
  const name = entry.name;
  if (typeof name !== "string" || !ACP_AGENT_NAME.test(name)) return `name ${JSON.stringify(name)} must match ${ACP_AGENT_NAME.source}`;
  if (BUILT_IN_HARNESSES.includes(name) || RESERVED_NAMES.includes(name)) return `${name}: the name is reserved`;
  if (taken.has(name)) return `${name}: the name is already used by an earlier entry`;
  const command = entry.command;
  if (!text(command)) return `${name}: command must be a non-empty string`;
  // A relative path would depend on the session's folder, which an agent controls.
  if (command.includes("/") && !path.isAbsolute(command)) return `${name}: command must be a bare name or an absolute path`;
  const args = entry.args ?? [];
  if (!Array.isArray(args) || args.length > MAX_ARGS || !args.every(text)) return `${name}: args must be an array of at most ${MAX_ARGS} non-empty strings`;
  const env = entry.env ?? {};
  if (!env || typeof env !== "object" || Array.isArray(env)) return `${name}: env must be an object of strings`;
  for (const [key, value] of Object.entries(env)) {
    if (!ENV_NAME.test(key) || typeof value !== "string" || value.length > MAX_TEXT || value.includes("\0")) return `${name}: env.${key} must be a string under a valid variable name`;
  }
  if (entry.label !== undefined && !text(entry.label)) return `${name}: label must be a non-empty string`;
  if (entry.mode !== undefined && !text(entry.mode)) return `${name}: mode must be a non-empty string`;
  if (entry.asks !== undefined && typeof entry.asks !== "boolean") return `${name}: asks must be true or false`;
  return {
    name, label: typeof entry.label === "string" ? entry.label.slice(0, 60) : name, command, args: [...args], env: { ...(env as Record<string, string>) },
    ...(typeof entry.mode === "string" ? { mode: entry.mode } : {}),
    // asks: false marks an agent that runs tools without a permission request, so supervised would supervise nothing.
    ...(entry.asks === false ? { asks: false as const } : {}),
  };
}

/** The configured agents, and one line per refused entry or refused file. A missing file is no agents and no problem. */
export function readAcpAgents(env: NodeJS.ProcessEnv = process.env): AcpAgentsRead {
  const file = acpAgentsFile(env);
  let body: string;
  try {
    const uid = process.getuid?.();
    const refused = unsafe(path.dirname(file), "directory", uid) || unsafe(file, "file", uid);
    if (refused) return { agents: [], problems: [`${ACP_AGENTS_FILE} ignored: ${refused}`] };
    body = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { agents: [], problems: [] };
    return { agents: [], problems: [`${ACP_AGENTS_FILE} ignored: ${(error as Error).message}`] };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch (error) { return { agents: [], problems: [`${ACP_AGENTS_FILE} ignored: ${(error as Error).message}`] }; }
  const list = (parsed as Raw | null)?.agents;
  if (!Array.isArray(list)) return { agents: [], problems: [`${ACP_AGENTS_FILE} ignored: it must hold {"agents": [...]}`] };
  const agents: AcpAgent[] = [];
  const problems: string[] = [];
  const taken = new Set<string>();
  for (const raw of list.slice(0, MAX_AGENTS)) {
    const agent = parseAgent(raw, taken);
    if (typeof agent === "string") { problems.push(`${ACP_AGENTS_FILE}: ${agent}`); continue; }
    taken.add(agent.name);
    agents.push(agent);
  }
  if (list.length > MAX_AGENTS) problems.push(`${ACP_AGENTS_FILE}: only the first ${MAX_AGENTS} agents are read`);
  return { agents, problems };
}

/** The configured agents. */
export function acpAgents(env: NodeJS.ProcessEnv = process.env): AcpAgent[] {
  return readAcpAgents(env).agents;
}

/** The configured agent of this name. */
export function acpAgent(name: unknown, env: NodeJS.ProcessEnv = process.env): AcpAgent | undefined {
  return typeof name === "string" ? acpAgents(env).find((agent) => agent.name === name) : undefined;
}

/** Whether a name is a harness a session can run as: a built-in, or a configured ACP agent. */
export function isHarnessName(name: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof name === "string" && (BUILT_IN_HARNESSES.includes(name) || acpAgent(name, env) !== undefined);
}

/**
 * Why this harness may not continue a stopped builder, or null when it may. A builder continuation opens with no place
 * and no mode asked of the operator, and an ACP agent starts only where both are shown; the UI route refuses the same.
 */
export function builderContinuationRefusal(harness: unknown, env: NodeJS.ProcessEnv = process.env): string | null {
  const agent = acpAgent(harness, env);
  return agent ? `${agent.label} cannot continue a builder; pick a built-in harness` : null;
}
