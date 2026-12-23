// What one session can do beyond its slash commands: how Send now reaches it, and whether the session menu's Compact works.
import { commandSupport } from "./slash-commands.js";

// Whether the runner can add input to a running turn: each adapter's capabilities.steer (runner/adapters).
export const STEERS = { claude: true, codex: true, cursor: false, opencode: true, pi: true };

/** What Send now does to a session's running turn. agent is a snapshot agent; runnerStatus is set while the runner holds it. */
export function sendNowEffect(agent) {
  if (!agent.runnerStatus) return "Send now reaches the agent at its next tool call.";
  return STEERS[agent.peer]
    ? "Send now adds this to the running turn."
    : "Send now cuts the running turn and starts the next one with this.";
}

/** Why the session menu's Compact cannot work, or "". Outside the runner every session at least takes a request. */
export function compactBlocked(agent) {
  const support = commandSupport(agent.peer, "compact");
  return agent.runnerStatus && support.status === "unsupported" ? support.reason : "";
}
