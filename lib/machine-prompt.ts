// Prompt text that did not come from the operator typing: wake runs, harness machinery, other agents, temmo.
// Pure, so the browser UI and the server share one definition.

// Prompt a wake run sends to a resumed session (lib/sessions/control.ts); it is not the operator typing.
export const WAKE_PROMPT = "Read the pending Temmo operator messages for this exact session and reply to the operator in the same Temmo conversation.";
// Set in the environment of harness runs started by wake, so their hooks never count as the operator.
export const WAKE_ENV = "TEMMO_WAKE";
export const SYSTEM_PROMPT_ENV = "TEMMO_SYSTEM_PROMPT";
// Prompt text that harness machinery (task notifications, subagent hand-backs), other agents, or temmo produced.
export const MACHINE_PREFIXES = ["<task-notification>", "[SYSTEM NOTIFICATION", "<agent-message", "<cross-session-message", "[temmo]", "Another Claude session sent a message", "[pulsar]", "<channel"];

// What temmo appends to a session's first prompt for the agent alone: its address, how a sandbox hands in work
// (lib/spawn.ts, runner/adapters/cli-sandbox.ts, lib/sandbox-pr.ts), and the lesson note (lib/lessons.ts).
const AGENT_NOTE = /\n\n\[temmo\] (?:Your address is |Spawned agent: your address is |This sandbox has no git remote: )[^\n]*|\s*<temmo-lessons>[\s\S]*?<\/temmo-lessons>/g;

/** A prompt without the notes temmo appended for the agent; a note the operator can act on, such as a failed worktree setup, stays. */
export function withoutAgentNotes(prompt: string): string {
  return prompt.replace(AGENT_NOTE, "");
}

/** True when prompt text came from harness machinery, another agent, or temmo itself. */
export function machinePrompt(prompt: unknown): boolean {
  const text = typeof prompt === "string" ? prompt.trimStart() : "";
  return MACHINE_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** True when a submitted prompt came from the operator: not a wake run, the wake prompt, or machine text. */
export function operatorPrompt(prompt: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const text = typeof prompt === "string" ? prompt.trim() : "";
  return env[WAKE_ENV] !== "1" && text !== "" && !machinePrompt(text) && text !== WAKE_PROMPT;
}
