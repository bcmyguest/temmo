// Choices behind the new-agent composer: the model menu grouped by harness, the mode pill, the place pill.
// The harness is carried by the model choice, so nothing about it is typed into the prompt.
import { fuzzyRank } from "./fuzzy.js";
import { MODE_LABELS, startModes } from "./start-mode.js";
import { modelsOf } from "./start-default.js";

export const HARNESS_LABELS = { claude: "Claude Code", codex: "Codex", cursor: "Cursor", opencode: "OpenCode", pi: "pi" };
/** The place pill's short label, and the full name its menu and aria-label use. */
export const PLACE_LABELS = { folder: "Folder", worktree: "Worktree", openshell: "OpenShell" };
export const PLACE_NAMES = { folder: "Local folder", worktree: "New git worktree", openshell: "OpenShell sandbox" };
// Claude Agent starts use the runner when code mode is on.
const CODE_MODE_START_HARNESSES = ["claude", "codex"];

/** The start payload's codeMode field: the toggle's value for a harness that has one, else nothing. */
export function codeModeField(harness, on, mode = "agent", place = "folder") {
  return CODE_MODE_START_HARNESSES.includes(harness) && (harness !== "claude" || (mode === "agent" && place !== "openshell")) ? { codeMode: on === true } : {};
}

/** After the harness changes: its listed model stays if it has one, else its first model. */
export function chooseHarness(choice, harness, models = {}) {
  if (choice?.harness === harness) return choice;
  const listed = modelsOf(models, harness);
  return { harness, model: listed.includes(choice?.model) ? choice.model : listed[0] || "" };
}

/** A mode the harness supports, or its first one; "agent" when the harness names none. */
export function modeChoice(mode, harness) {
  const modes = startModes(harness);
  return modes.includes(mode) ? mode : modes[0] || "agent";
}

/** The mode pill's menu: only modes the harness supports, labelled Agent / Ask / Plan. */
export function modeOptions(harness) {
  return startModes(harness).map(id => ({ id, label: MODE_LABELS[id] || id }));
}

/** The place pill's menu: only the places the server says this project can start in. */
export function placeOptions(places = []) {
  return places.map(id => ({ id, label: PLACE_LABELS[id] || id, name: PLACE_NAMES[id] || id }));
}

/** The places this harness may start in: OpenShell only for a harness the server lists as able to run there. */
export function harnessPlaces(places = [], harness = "", sandboxHarnesses = []) {
  return places.filter(id => id !== "openshell" || sandboxHarnesses.includes(harness));
}

/** The place pill's choice: the current one while still offered, else the configured start place, else Folder, else the first. */
export function placeChoice(current, places = [], preferred = "folder") {
  if (current && places.includes(current)) return current;
  if (places.includes(preferred)) return preferred;
  return places.includes("folder") ? "folder" : places[0] || "folder";
}

/** What the model pill shows: the model, or its harness name while no model has loaded. */
export function modelLabel(choice) {
  return choice?.model || HARNESS_LABELS[choice?.harness] || "Model";
}

/**
 * The model menu, grouped by harness: every startable harness with a loaded model list, in the order given. A query
 * filters across groups by the model name, its harness label and its harness id; an empty query lists everything.
 */
export function modelGroups({ startable = [], models = {}, query = "", limit = 300 } = {}) {
  const all = startable.flatMap(harness => modelsOf(models, harness).map(model => ({ harness, model })));
  const text = String(query || "").trim();
  const ranked = text ? fuzzyRank(text, all, item => [item.model, HARNESS_LABELS[item.harness], item.harness], limit) : all.slice(0, limit);
  const groups = [];
  for (const item of ranked) {
    const group = groups.find(entry => entry.harness === item.harness);
    if (group) group.models.push(item.model);
    else groups.push({ harness: item.harness, label: HARNESS_LABELS[item.harness] || item.harness, models: [item.model] });
  }
  return groups;
}

/**
 * The groups with the preferred picks first: a harness moves up to the place of its earliest pick, and its picked models
 * lead its rows in pick order. Picks the groups do not list are ignored, and the rest keep the order they came in.
 */
export function rankGroups(groups = [], prefer = []) {
  const listed = item => groups.some(group => group.harness === item?.harness && group.models.includes(item?.model));
  const picks = prefer.filter((item, i) => listed(item) && prefer.findIndex(other => other.harness === item.harness && other.model === item.model) === i);
  const harnessRank = harness => { const at = picks.findIndex(item => item.harness === harness); return at < 0 ? Infinity : at; };
  const ordered = groups.map((group, index) => ({ group, index })).sort((a, b) => harnessRank(a.group.harness) - harnessRank(b.group.harness) || a.index - b.index);
  return ordered.map(({ group }) => {
    const first = picks.filter(item => item.harness === group.harness).map(item => item.model);
    return { ...group, models: [...first, ...group.models.filter(model => !first.includes(model))] };
  });
}

/** The groups flattened in menu order, for keyboard selection. */
export function flatModels(groups) {
  return groups.flatMap(group => group.models.map(model => ({ harness: group.harness, model })));
}

/** Scrolls the menu's list so its selected row shows, at the nearest edge; a missing list or row does nothing. */
export function revealSelected(list) {
  list?.querySelector?.('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
}

/** The row a keyboard move lands on, wrapping past either end; 0 for an empty list. */
export function moveActive(active, delta, length) {
  if (length <= 0) return 0;
  return (((active + delta) % length) + length) % length;
}

/** The model Enter picks at the keyboard position, or null when the menu lists nothing. */
export function activeModel(listed, active) {
  if (!listed.length) return null;
  return listed[Math.min(Math.max(active, 0), listed.length - 1)];
}

/**
 * The composer's permission picker for a start: null when it does not apply (Ask or Plan mode, no entry for the harness);
 * fixed full-access in OpenShell; else the operator's pick for this thread, or the snapshot's resolved default.
 * A Claude code-mode start runs supervised unless a permissionDefault names its mode (web/server/ui.ts start).
 */
export function permissionChoice(defaults, harness, { mode = "agent", place = "folder", codeMode = false, pick = "" } = {}) {
  const entry = defaults?.harnesses?.[harness];
  if (mode !== "agent" || !entry) return null;
  if (place === "openshell") return { current: "full-access", label: "full-access", modes: [], fixed: true, source: "openshell", send: {} };
  const configured = entry.source === "project" || entry.source === "global";
  const fallback = harness === "claude" && codeMode && !configured ? "supervised" : entry.mode;
  const picked = pick && entry.modes.includes(pick) ? pick : "";
  const current = picked || fallback || "";
  return { current, label: current || entry.claude || "default", modes: entry.modes, fixed: false, source: picked ? "thread" : entry.source, send: picked ? { permissionMode: picked } : {} };
}
