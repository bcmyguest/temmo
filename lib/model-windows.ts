// Context windows for harnesses that report tokens but no window. Each row cites its source in docs/phone-ui.md; an unlisted model has none.
type Windows = Record<string, number>;
const M1 = 1_000_000, MI = 1_048_576;

// Claude Code: https://code.claude.com/docs/en/model-config#extended-context and https://platform.claude.com/docs/en/models/overview
const CLAUDE = {
  "claude-fable-5": M1, "claude-fable-5-1": M1, "claude-fable-5-2": M1,
  "claude-opus-4-7": M1, "claude-opus-4-8": M1, "claude-opus-5": M1, "claude-opus-5-5": M1, "claude-opus-5-6": M1,
  "claude-sonnet-5": M1, "claude-sonnet-5-5": M1, "claude-sonnet-5-6": M1, "claude-haiku-5-5": M1,
  "claude-opus-4-6": 200_000, "claude-opus-4-5": 200_000, "claude-opus-4-1": 200_000,
  "claude-sonnet-4-6": 200_000, "claude-sonnet-4-5": 200_000, "claude-haiku-4-5": 200_000,
} satisfies Windows;
// The models whose [1m] suffix raises a 200k window to 1M.
const CLAUDE_1M_SUFFIX = ["claude-opus-4-6", "claude-sonnet-4-6"];

// Cursor's default window, from each model's page under https://docs.grok.com/build/agents-window/models/
const CURSOR = {
  "grok-4.7": 256_000, "grok-4.6": 256_000, "grok-4.5": 256_000, "composer-2.5": 200_000,
  "claude-fable-5": 300_000, "claude-fable-5-1": 300_000, "claude-fable-5-2": 300_000,
  "claude-opus-4-8": 300_000, "claude-opus-5": 300_000, "claude-opus-5-5": 300_000, "claude-opus-5-6": 300_000,
  "claude-sonnet-5": 200_000, "claude-sonnet-5-5": 200_000, "claude-sonnet-5-6": 300_000, "claude-haiku-5-5": 300_000,
  "gpt-6-sol": 272_000, "gpt-6.1-sol": 272_000, "gpt-6.2-sol": 272_000, "gpt-6.3-astra": 272_000,
  "gemini-4-carbon": 200_000, "muse-ember-1.1": 300_000,
} satisfies Windows;
// Cursor ids end in thinking, effort and speed words, and name its own Grok builds cursor-grok. max is the top effort level, not Max Mode.
const CURSOR_SUFFIX = /(?:-(?:thinking|low|medium|high|xhigh|max|fast))+$/;

// OpenCode's catalog: limit.context in https://models.dev/api.json, read 2026-12-23.
const OPENCODE = {
  "opencode/big-pickle": 200_000, "opencode/deepseek-v4.1-flash-free": 200_000, "opencode/mimo-v2.6-flash-free": 200_000,
  "opencode/flint-v1.1-free": 262_144, "opencode/iceman-free": 262_144, "opencode/nemotron-3.5-lightning-free": 262_144,
  "opencode/hy4-flash-free": MI, "opencode/muse-ember-1.1-free": MI, "opencode/nemotron-3.5-super-vl-free": MI, "opencode/subq-savant-1.4-free": 4 * MI,
  "github-copilot/claude-haiku-4.5": 200_000, "github-copilot/claude-opus-4.8": 200_000, "github-copilot/claude-sonnet-4.6": 200_000,
  "github-copilot/claude-fable-5.1": M1, "github-copilot/claude-fable-5.2": M1, "github-copilot/claude-haiku-5.5": M1,
  "github-copilot/claude-opus-5.5": M1, "github-copilot/claude-opus-5.6": M1,
  "github-copilot/claude-sonnet-5": M1, "github-copilot/claude-sonnet-5.5": M1, "github-copilot/claude-sonnet-5.6": M1,
  "github-copilot/grok-4.5": 500_000, "github-copilot/grok-4.7": 500_000,
  "github-copilot/gemini-4-carbon": MI, "github-copilot/gemini-4-hydrogen": MI, "github-copilot/gemini-4-neon": MI,
  "github-copilot/gemini-helium": MI, "github-copilot/kimi-k3.1-pro": MI,
  "github-copilot/gpt-5.3-codex": 400_000, "github-copilot/gpt-5.4-nano": 400_000,
  "github-copilot/gpt-5.6-luna": 1_050_000, "github-copilot/gpt-5.6-sol": 1_050_000, "github-copilot/gpt-6-astra": 1_050_000,
  "github-copilot/gpt-6-luna": 1_050_000, "github-copilot/gpt-6-sol": 1_050_000, "github-copilot/gpt-6.1-sol": 1_050_000,
  "github-copilot/gpt-6.1-terra": 1_050_000, "github-copilot/gpt-6.2-astra": 1_050_000, "github-copilot/gpt-6.2-sol": 1_050_000,
  "github-copilot/gpt-6.3-astra": 1_050_000, "github-copilot/mai-code-2": 1_050_000, "github-copilot/mai-code-2-flash": 1_050_000,
} satisfies Windows;

const lookup = (table: Windows, name: string) => Object.hasOwn(table, name) ? table[name] : null;

/** A Claude model id without its provider prefix, date and [1m] suffix. */
export const claudeModelName = (model: string) => model.replace(/\[1m\]$/, "").replace(/^anthropic\//, "").replace(/-\d{8}$/, "").replaceAll(".", "-");

function claudeWindow(model: string): number | null {
  const long = model.endsWith("[1m]");
  const name = claudeModelName(model);
  return long && CLAUDE_1M_SUFFIX.includes(name) ? M1 : lookup(CLAUDE, name);
}

/** A model's context window in tokens on a harness, or null when no source confirms one. */
export function modelWindow(harness: string, model: unknown): number | null {
  if (typeof model !== "string") return null;
  switch (harness) {
    case "claude": return claudeWindow(model);
    case "cursor": return lookup(CURSOR, model.replace(CURSOR_SUFFIX, "").replace(/^cursor-(?=grok-)/, ""));
    case "opencode": return lookup(OPENCODE, model);
    default: return null;
  }
}

/** The harness's own window, else the model's; null when the tokens exceed the model's, since the session then runs a larger one. */
export function contextWindow({ tokens, window }: { tokens: number | null; window: number | null }, harness: string, model: unknown): number | null {
  if (window !== null || tokens === null) return window;
  const listed = modelWindow(harness, model);
  return listed !== null && tokens > listed ? null : listed;
}
