/**
 * Which temmo tools a session's MCP list shows. Every definition costs prompt tokens on every turn, so sessions temmo
 * starts (managed) see a 16-tool worker set plus what their pattern role needs. Host sessions the operator starts are
 * unchanged, and TEMMO_FULL_TOOLS=1 restores the full list. Only the listing is trimmed: run_code and direct calls keep
 * every tool.
 */
import { MANAGED_ENV } from "./agent-guard.ts";
import { ATTEMPT_ENV } from "./attempt-mail.ts";

export const FULL_TOOLS_ENV = "TEMMO_FULL_TOOLS";
/** The pattern role id of a session a pattern run started; the runner sets it with the managed env. */
export const PATTERN_ROLE_ENV = "TEMMO_PATTERN_ROLE";

export const WORKER_TOOLS = [
  "ask_question", "request_approval", "request_pr", "fetch_origin", "send_to_all", "list_agents", "send", "respond", "wait",
  "inbox", "set_identity", "session_pad", "task_list", "task_update", "reserve_paths", "release_paths",
] as const;
const ROLE_TOOLS = ["pattern_advance"];
// Roles that run the backlog and its team members.
const LEAD_ROLES = new Set(["pm", "ceo", "lane"]);
const LEAD_TOOLS = ["team_status", "team_start"];

type Env = Record<string, string | undefined>;

/** The tool names to list for a session with this env, in the order given. */
export function agentToolNames(names: readonly string[], env: Env): string[] {
  if (env[MANAGED_ENV] !== "1" || env[FULL_TOOLS_ENV] === "1") return [...names];
  const role = env[PATTERN_ROLE_ENV];
  const keep = new Set<string>([...WORKER_TOOLS, ...(role ? ROLE_TOOLS : []), ...(role && LEAD_ROLES.has(role) ? LEAD_TOOLS : [])]);
  return names.filter((name) => keep.has(name));
}

/** The session env's pattern role, full-tools switch and attempt, for a sandboxed harness's env: its MCP server then lists the same tools and drops a sibling attempt's messages. */
export function toolListEnv(env: Env = {}): Record<string, string> {
  return Object.fromEntries([PATTERN_ROLE_ENV, FULL_TOOLS_ENV, ATTEMPT_ENV].flatMap((key) => (typeof env[key] === "string" ? [[key, env[key]]] : [])));
}
