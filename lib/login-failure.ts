// What each agent CLI says without a usable login, and the check that reads it. Pure and import-free, so the browser
// UI (web/lib/project-feed.js) and the server share one definition, as lib/machine-prompt.ts does; lib/agent-login.ts
// re-exports it. The words are each CLI's own, measured on the real CLIs (docs/phone-ui.md "When an agent is not logged in").

const ERRORS = {
  claude: /^not logged in|please run \/login|^failed to authenticate|^authentication_failed$/i,
  codex: /^not logged in|^unexpected status 401 unauthorized/i,
  pi: /^no api key found/i,
} as const;
const ACP_ERROR = /^authentication required|^not logged in/i;

/** True when a failed turn or start failed for want of a login. detail is the run error's own metadata. */
export function loginFailure(harness: string, message: unknown, detail: Record<string, unknown> = {}): boolean {
  if (detail.codexErrorInfo === "unauthorized") return true;
  if (harness === "opencode") return detail.status === 401;
  const errors = Object.hasOwn(ERRORS, harness) ? ERRORS[harness as keyof typeof ERRORS] : ACP_ERROR;
  return typeof message === "string" && errors.test(message.trim());
}
