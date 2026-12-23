/** Whether a prompt was typed at a terminal: the only sign that the operator is there (docs/afk.md). */
import { readlinkSync, statSync } from "node:fs";
import type { HarnessProcess } from "./process.ts";
import { operatorPrompt, SYSTEM_PROMPT_ENV } from "./machine-prompt.ts";
import { MANAGED_ENV } from "./agent-guard.ts";

// Set by Claude Code while Remote Control is connected; its hooks do not say whether the phone or the keyboard sent a prompt.
const REMOTE_CONTROL_ENV = "CLAUDE_CODE_BRIDGE_SESSION_ID";
// The kernel rounds a terminal's read time to 8 seconds; the rest covers a slow hook start.
const TYPED_WITHIN_MS = 60_000;

/** When the process last read its terminal (ms), or null when its input is no terminal. */
export function terminalReadAt(pid: number): number | null {
  const stdin = `/proc/${pid}/fd/0`;
  try {
    return /^\/dev\/(pts\/|tty)/.test(readlinkSync(stdin)) ? statSync(stdin).atimeMs : null;
  } catch {
    return null;
  }
}

export function typedAtTerminal({ harness, prompt, proc, env, now = Date.now(), readAt = terminalReadAt }: {
  harness: string; prompt: unknown; proc: HarnessProcess | null; env: NodeJS.ProcessEnv; now?: number; readAt?: (pid: number) => number | null;
}): boolean {
  // Cursor has no hook that tells a terminal from its IDE, so it stays manual.
  if (harness === "cursor" || !proc || proc.headless || !operatorPrompt(prompt, env)) return false;
  if (env[SYSTEM_PROMPT_ENV] === "1" || env.TEMMO_OWNED || env.TEMMO_BUILDER || env[MANAGED_ENV] === "1") return false;
  const read = readAt(proc.pid);
  if (read === null) return false;
  // With Remote Control connected, only fresh keyboard input proves the prompt came from this terminal.
  return !env[REMOTE_CONTROL_ENV] || now - read < TYPED_WITHIN_MS;
}
