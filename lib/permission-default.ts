// The permission mode a new operator-started thread takes: per-thread pick > project default > global default (docs/configuration.md).
import { autoDefaults, explicitProjects } from "./config.ts";

export const PERMISSION_DEFAULT_KEY = "permissionDefault";
// Runner modes from safest to least safe; a harness without the configured mode takes the next safer one it has.
export const PERMISSION_ORDER: readonly string[] = ["supervised", "accept-edits", "auto", "full-access"];

export type PermissionSource = "thread" | "project" | "global";
export type StartPermission = { mode: string; requested: string; source: PermissionSource } | { error: string } | null;

const problem = (where: string, value: unknown) => `${where} ${PERMISSION_DEFAULT_KEY} must be one of ${PERMISSION_ORDER.join(", ")}; got ${JSON.stringify(value)}`;

/** The configured defaults: defaults.json and this project's projects.json entry, each null when unset, with any invalid value named in problems. */
export function permissionDefaults(project: string, env: NodeJS.ProcessEnv = process.env) {
  const globalValue = autoDefaults(env)?.[PERMISSION_DEFAULT_KEY];
  const projectValue = explicitProjects(env).find((entry) => entry.project === project)?.[PERMISSION_DEFAULT_KEY];
  const problems: string[] = [];
  const read = (where: string, value: unknown) => {
    if (value === undefined || value === null) return null;
    if (typeof value === "string" && PERMISSION_ORDER.includes(value)) return value;
    problems.push(problem(where, value));
    return null;
  };
  return { global: read("defaults.json", globalValue), project: read(`projects.json ${project}`, projectValue), problems };
}

/** The mode itself when allowed, else the next safer allowed mode; null when none is. */
export function saferMode(mode: string, allowed: readonly string[]): string | null {
  const at = PERMISSION_ORDER.indexOf(mode);
  for (let i = at; i >= 0; i--) if (allowed.includes(PERMISSION_ORDER[i])) return PERMISSION_ORDER[i];
  return null;
}

/**
 * The mode an operator start takes from a pick or the configured defaults; null leaves the caller's own fallback
 * (claudePermissionMode, then supervised). allowed lists the modes the harness supports at this place. Members and
 * OpenShell starts get null: they keep auto / team.dot permission and OPENSHELL_PERMISSION.
 */
export function startPermission({ project, picked, allowed, member = false, place = "folder", env = process.env }: {
  project: string; picked?: unknown; allowed: readonly string[]; member?: boolean; place?: string; env?: NodeJS.ProcessEnv;
}): StartPermission {
  if (member || place === "openshell") return null;
  if (picked !== undefined && picked !== null && picked !== "") {
    if (typeof picked !== "string" || !allowed.includes(picked)) return { error: `permissionMode ${JSON.stringify(picked)} is not available here; pick one of ${allowed.join(", ")}` };
    return { mode: picked, requested: picked, source: "thread" };
  }
  const set = permissionDefaults(project, env);
  // An invalid project value refuses the start rather than silently taking the global one.
  if (set.problems.length) return { error: set.problems.join("; ") };
  const [requested, source]: [string | null, PermissionSource] = set.project ? [set.project, "project"] : [set.global, "global"];
  if (!requested) return null;
  const mode = saferMode(requested, allowed);
  return mode ? { mode, requested, source } : { error: `no permission mode at or below ${requested} is available here` };
}
