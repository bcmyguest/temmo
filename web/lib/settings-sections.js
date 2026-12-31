import { ALERT_LEVELS } from "./alert-level.js";

// The Settings page's groups in list order: each id is its address (level=settings&section=<id>) and its plain label.
export const SETTINGS_SECTIONS = [
  ["notifications", "Notifications"],
  ["appearance", "Appearance"],
  ["agents", "Agents and models"],
  ["pull-requests", "Pull requests"],
  ["previews", "Previews"],
  ["scheduled", "Scheduled jobs"],
  ["lessons", "Lessons"],
  ["closed", "Closed projects"],
  ["account", "Account"],
];
export const SECTION_IDS = SETTINGS_SECTIONS.map(([id]) => id);
export const THEME_LABELS = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];

/**
 * The groups a viewer sees: Closed projects only when a project is closed, Account only when someone is signed in.
 * Hosted servers hide nothing here; the factory entries are hidden by their own groups.
 */
export function visibleSections({ closed = 0, account = false } = {}) {
  return SETTINGS_SECTIONS.filter(([id]) => (id !== "closed" || closed > 0) && (id !== "account" || account));
}

/** The short value a group's row shows from state already in the page (no request), or "" when it shows none. */
export function sectionValue(id, { alerts = "", theme = "", closed = 0 } = {}) {
  if (id === "notifications") return ALERT_LEVELS.find(([level]) => level === alerts)?.[1] || "";
  if (id === "appearance") return THEME_LABELS.find(([name]) => name === theme)?.[1] || "";
  if (id === "closed") return closed > 0 ? String(closed) : "";
  return "";
}

/** The group a desktop shows at level=settings with no section: the first one the viewer sees. */
export function defaultSection(visible) {
  return visible[0]?.[0] || "";
}
