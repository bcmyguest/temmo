import { ALERT_LEVELS } from "./alert-level.js";

export const THEME_LABELS = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];
const labels = options => options.map(([, label]) => label).join(" ");

/**
 * The Settings page's groups in page order: each id is its address (level=settings&section=<id>), its plain label, and its
 * settings. A setting's words are what search reads: its title, what the page says about it, its options, then synonyms.
 */
export const SETTINGS_SECTIONS = [
  ["notifications", "Notifications", {
    level: "Phone alerts Which notifications buzz the phone; every message still reaches the chat. " + labels(ALERT_LEVELS) + " push alert level mute silence quiet sound vibrate bell",
    device: "This device Browser push App push turn on turn off send test notification alert blocked permission",
  }],
  ["appearance", "Appearance", { theme: "Theme " + labels(THEME_LABELS) + " mode night day color colour" }],
  ["agents", "Agents and models", {
    fallbacks: "Fallback models Tried in this order by every team that sets no fallbacks of its own, and saved to defaults.json add remove move harness backup provider claude codex",
    limit: "When a usage limit hits Start a replacement The configured fallback starts right away. Wait for the reset Each session continues by itself when the limit resets; a limit whose reset is unknown still starts a replacement. quota rate limit",
    concurrency: "Concurrency limits Factory runs at once Team runs at once, per project Feature lanes per factory run Live sessions per harness or model Spawned agents per session Starts waiting for a slot Edit limits parallel queue maximum cap",
    host: "Run without a sandbox When this applies When no sandbox is available, sessions start on this machine without asking. Agents started by other agents, and builders, still need the sandbox. The agent can then read and change anything your account can. host openshell isolation security",
  }],
  ["pull-requests", "Pull requests", {
    merge: "Auto-merge What auto-merge does Lets Approve and land hand a PR to GitHub to merge. The PR must be approved, reviewed as low or medium risk, and green. While on, it replaces Merge now. PRs that agents merge, and auto-deploy, are separate. automatic automerge github ci checks pr land",
  }],
  ["previews", "Previews", {
    previews: "Dev server previews What a preview does A session can ask to show a port it serves. Nothing opens until you tap Open preview. Each preview is reachable only over your tailnet and closes after an hour, or when its session ends. tailscale localhost link",
  }],
  ["scheduled", "Scheduled jobs", { jobs: "schedules cron timer recurring runs interval" }],
  ["lessons", "Lessons", { lessons: "Project harness reflection learned memory mistakes evidence" }],
  ["closed", "Closed projects", { closed: "Reopen archive archived restore hidden" }],
  ["account", "Account", {
    user: "Signed in as Sign out logout log out signout user github login",
    server: "Server Change server address url host disconnect switch connect",
  }],
];
export const SECTION_IDS = SETTINGS_SECTIONS.map(([id]) => id);

/** The groups a viewer sees: Closed projects only when one is closed, Account only when someone is signed in or the page runs in the app. */
export function visibleSections({ closed = 0, signedIn = false, app = false } = {}) {
  return SETTINGS_SECTIONS.filter(([id]) => (id !== "closed" || closed > 0) && (id !== "account" || signedIn || app))
    .map(([id, label, { user, ...rest }]) => [id, label, user && signedIn ? { user, ...rest } : rest]);
}

const plain = text => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** True when every word of the query starts a word of the text; an empty query matches everything. */
export function matches(query, text) {
  const words = " " + plain(text);
  return plain(query).split(" ").every(word => words.includes(" " + word));
}

/**
 * The settings a query leaves in each group, by group id; a group that matches nothing is absent. A group's own title brings
 * every setting in it. items holds the rows inside a one-setting group (closed projects, lessons), which match one by one.
 */
export function searchSections(sections, query, items = {}) {
  return Object.fromEntries(sections.map(([id, label, settings]) => [id, Object.keys(settings).filter(key =>
    matches(query, label) || matches(query, settings[key]) || (items[id] || []).some(item => matches(query, item)))]).filter(([, found]) => found.length));
}

/** The rows of a one-setting group a query leaves: every row when the group itself matches, else the rows that do. */
export function searchItems(id, query, rows, text = row => row) {
  const [, label, settings] = SETTINGS_SECTIONS.find(([key]) => key === id);
  return matches(query, label) || Object.values(settings).some(words => matches(query, words)) ? rows : rows.filter(row => matches(query, text(row)));
}
