/**
 * The HTTPS origin the UI server accepts POSTs from (docs/phone-ui.md#ui-settings): TEMMO_UI_ORIGIN, or the
 * "uiOrigin" `temmo phone` stores in defaults.json. The UI resolves it once at start (web/server/instance.js),
 * so a change needs a restart; `temmo phone` prints that command and never restarts anything.
 */
import { autoDefaults } from "./config.ts";

type Env = NodeJS.ProcessEnv;

/** Whether s is a single HTTPS origin without a trailing slash, the shape createUi (web/server/ui.ts) accepts. */
export function isValidUiOrigin(s: unknown): s is string {
  return typeof s === "string" && s.startsWith("https://") && !s.endsWith("/") && URL.canParse(s) && new URL(s).origin === s;
}

/** The origin the UI should use: TEMMO_UI_ORIGIN when set, else defaults.json "uiOrigin" when valid, else "". */
export function uiOriginSetting(env: Env = process.env): string {
  const fromEnv = env.TEMMO_UI_ORIGIN;
  if (fromEnv) return fromEnv;
  const configured = autoDefaults(env)?.uiOrigin;
  return isValidUiOrigin(configured) ? configured : "";
}
