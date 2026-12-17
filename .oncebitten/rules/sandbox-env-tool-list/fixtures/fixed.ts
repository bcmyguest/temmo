import { toolListEnv } from "../../lib/tool-sets.ts";
import { MANAGED_ENV } from "../../lib/subagent-guard.ts";

const HOME_IN = "/sandbox/home";
const TOOL_ENV = { PATH: "/sandbox/tools/bin:/usr/bin:/bin" };

// The image has no git, so the server and its shell tools get the host's under /sandbox/tools.
export function serveEnv(sessionEnv: Record<string, string>, managed: boolean) {
  return {
    ...TOOL_ENV, ...toolListEnv(sessionEnv), HOME: HOME_IN, XDG_CONFIG_HOME: `${HOME_IN}/.config`, TEMMO_OWNED: "opencode",
    ...(managed ? { [MANAGED_ENV]: "1" } : {}),
  };
}
