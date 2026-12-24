// An agent CLI without a login: how its errors say so, the command that logs in, and a check that starts no session.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acpAgent } from "./acp-agents.ts";
import { cursorBinary } from "./harness.ts";
import { runTool, type Env } from "./sandbox.ts";

/** Who needs a login and, where the CLI's own help names one, the command that logs in. */
export type LoginNeed = { name: string; command?: string };

const NAMES = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "pi" } as const;
const COMMANDS = { claude: "claude auth login", codex: "codex login", opencode: "opencode auth login" } as const;
// What each CLI says without a usable login, measured on the real CLIs (docs/phone-ui.md "When an agent is not logged in").
const ERRORS = {
  claude: /^not logged in|please run \/login|^failed to authenticate|^authentication_failed$/i,
  codex: /^not logged in|^unexpected status 401 unauthorized/i,
  pi: /^no api key found/i,
} as const;
const ACP_ERROR = /^authentication required|^not logged in/i;
const CHECK_TIMEOUT_MS = 8_000;

/** True when a failed turn or start failed for want of a login. detail is the run error's own metadata. */
export function loginFailure(harness: string, message: unknown, detail: Record<string, unknown> = {}): boolean {
  if (detail.codexErrorInfo === "unauthorized") return true;
  if (harness === "opencode") return detail.status === 401;
  return typeof message === "string" && (own(ERRORS, harness) ?? ACP_ERROR).test(message.trim());
}

/** The agent's name and its login command; an ACP agent's CLI has no command Temmo knows. */
export function loginNeed(harness: string, { env, model }: { env: Env; model?: unknown }): LoginNeed {
  if (harness === "cursor") {
    const bin = cursorBinary(env.PATH, env.HOME || homedir());
    return { name: bin === "grok" ? "Grok" : "Cursor", command: `${bin} login` };
  }
  if (harness === "pi") {
    const provider = typeof model === "string" && model.includes("/") ? model.split("/")[0] : "<provider>";
    return { name: NAMES.pi, command: `pi auth login ${provider}` };
  }
  const command = own(COMMANDS, harness);
  return { name: own(NAMES, harness) ?? acpAgent(harness, env)?.label ?? harness, ...(command ? { command } : {}) };
}

/** The sentence that names the fix after a failed start. */
export function loginClause({ name, command }: LoginNeed): string {
  return command ? `${name} is not logged in: run ${command}, then start it again` : `${name} is not logged in: log in with its own CLI, then start it again`;
}

// Codex on another provider or an API key needs no `codex login`, and its status command does not say so.
function codexElsewhere(env: Env): boolean {
  if (env.CODEX_API_KEY || env.OPENAI_API_KEY) return true;
  const config = join(env.CODEX_HOME || join(env.HOME || homedir(), ".codex"), "config.toml");
  try { return /^\s*(model_provider|profile)\s*=/m.test(readFileSync(config, "utf8")); } catch { return false; }
}

// One yes-or-no field of a CLI's JSON status; null when it is not there.
function flag(text: string, key: string): boolean | null {
  try {
    const value = JSON.parse(text)?.[key];
    return typeof value === "boolean" ? value : null;
  } catch { return null; }
}

const own = <T extends object>(table: T, key: string): T[keyof T] | undefined => Object.hasOwn(table, key) ? table[key as keyof T] : undefined;

/**
 * Whether the CLI has a login, from its own status command: false only when it says no, null when it cannot tell.
 * Only that answer is kept; the output, which can name an account, is dropped.
 */
export async function hasLogin(harness: string, env: Env): Promise<boolean | null> {
  const ask = (bin: string, args: string[]) => runTool(bin, args, { env, timeoutMs: CHECK_TIMEOUT_MS });
  if (harness === "claude") {
    return flag((await ask("claude", ["auth", "status", "--json"])).stdout, "loggedIn");
  }
  if (harness === "codex") {
    const { code, stdout, stderr } = await ask("codex", ["login", "status"]);
    if (code === 0) return true;
    return /^not logged in/im.test(stdout + "\n" + stderr) && !codexElsewhere(env) ? false : null;
  }
  if (harness === "cursor") {
    const bin = cursorBinary(env.PATH, env.HOME || homedir());
    if (bin === "grok" || env.CURSOR_API_KEY) return null;
    return flag((await ask(bin, ["status", "--format", "json"])).stdout, "isAuthenticated");
  }
  return null;
}
