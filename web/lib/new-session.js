// Choices behind the new-agent composer: the model menu grouped by harness, the mode pill, the place pill.
// The harness is carried by the model choice, so nothing about it is typed into the prompt.
import { fuzzyRank } from "./fuzzy.js";
import { MODE_LABELS, startModes } from "./start-mode.js";
import { modelsOf } from "./start-default.js";
import { HARNESS_MODE_NAMES } from "./permission-modes.js";

export const HARNESS_LABELS = { claude: "Claude Code", codex: "Codex", cursor: "Grok", opencode: "OpenCode", pi: "pi" };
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

/** What the model pill shows: the model, or its harness name while no model has loaded or the harness lists none. */
export function modelLabel(choice) {
  return choice?.model || HARNESS_LABELS[choice?.harness] || choice?.harness || "Model";
}

/** What a model row shows: a harness without a model list (a configured ACP agent) has one row, its own default. */
export const DEFAULT_MODEL_LABEL = "Default model";

/**
 * Whether a startable harness has no entry in the loaded model lists: a configured ACP agent, whose models are known
 * only once a session is open. It still gets one menu row, with no model named.
 */
export function listsNoModels(models, harness) {
  return Object.keys(models || {}).length > 0 && !Object.hasOwn(models, harness);
}

/**
 * The model menu, grouped by harness: every startable harness with a loaded model list, in the order given. A query
 * filters across groups by the model name, its harness label and its harness id; an empty query lists everything.
 * The listed picks in `first` lead: each one's harness moves up to it, and it heads that harness's models.
 */
export function modelGroups({ startable = [], models = {}, query = "", limit = 300, first = [] } = {}) {
  const listed = startable.flatMap(harness => (listsNoModels(models, harness) ? [{ harness, model: "" }] : modelsOf(models, harness).map(model => ({ harness, model }))));
  const leads = first.flatMap(pick => listed.find(item => item.harness === pick.harness && item.model === pick.model) ?? []);
  const all = [...new Set([...leads, ...listed])];
  const text = String(query || "").trim();
  const ranked = text ? fuzzyRank(text, all, item => [item.model || DEFAULT_MODEL_LABEL, HARNESS_LABELS[item.harness], item.harness], limit) : all.slice(0, limit);
  const groups = [];
  for (const item of ranked) {
    const group = groups.find(entry => entry.harness === item.harness);
    if (group) group.models.push(item.model);
    else groups.push({ harness: item.harness, label: HARNESS_LABELS[item.harness] || item.harness, models: [item.model] });
  }
  return groups;
}

/** The groups flattened in menu order, for keyboard selection. */
export function flatModels(groups) {
  return groups.flatMap(group => group.models.map(model => ({ harness: group.harness, model })));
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

/** What the permission pill calls a mode; full access names what it reaches, whatever the harness calls it. */
export function permissionName(mode, harness, sandboxed = false) {
  if (mode === "full-access") return sandboxed ? "Full access inside the sandbox" : "Full access to this machine";
  return HARNESS_MODE_NAMES[harness]?.[mode] || mode;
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
