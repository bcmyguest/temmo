// What the factory control says: state names, the one-line status and its times, read in the plan's own timezone.
import { askServer } from "./ask-server.ts";

export { askServer };

export const FACTORY_STATES = [
  ["off", "Off", "No factory runs start and no tick work."],
  ["draining", "Draining", "Running work finishes and approved PRs merge. No new run, session or thread starts, so a PR that still needs a review run waits."],
  ["running", "Running", "The factory starts runs up to its cap."],
  ["scheduled", "Scheduled", "Running inside the window, off outside it."],
];
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const MINUTE_MS = 60_000;

export const stateLabel = state => FACTORY_STATES.find(([id]) => id === state)?.[1] || "Off";

/** The state in words for a project: "Factory on", "Factory off" or "Factory draining". */
export function factoryWord(state) {
  return state === "off" || state === "draining" ? "Factory " + stateLabel(state).toLowerCase() : "Factory on";
}

/** Why a project starts no session, for project rows: "draining", "new work held" (a hold while the factory does not run) or "". */
export function heldNote(factory) {
  if (factory?.state === "draining") return "draining";
  return factory?.held ? "new work held" : "";
}

/** "Mon 09:00" in the given timezone. */
export function whenIn(timeZone, at) {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).replace(",", "");
}

/** The status line's parts after the state name, most urgent first. */
export function statusParts(status) {
  if (!status) return [];
  const { state, starts, runs, today, timeZone, changesAt, problem } = status;
  const parts = [];
  if (problem) parts.push("not starting: settings unreadable");
  if (state === "scheduled" && changesAt) parts.push((starts ? "open until " : "closed until ") + whenIn(timeZone, changesAt));
  else if (state === "scheduled" && !problem) parts.push(starts ? "always open" : "window never opens");
  parts.push(`${runs.inFlight} of ${runs.cap} ${runs.cap === 1 ? "run" : "runs"} in flight`);
  parts.push(today.ceiling === null ? `${today.runs} today, no ceiling` : `${today.runs} of ${today.ceiling} today`);
  if (starts && today.ceiling !== null && today.runs >= today.ceiling) parts.push("ceiling reached until " + whenIn(timeZone, today.resetsAt));
  return parts;
}

/** When the factory next looks for work. A sheet left open rolls over to the following tick. */
export function nextTickText(tick, now) {
  if (tick.problem) return "Next tick unknown: " + tick.problem;
  const missed = Math.max(0, Math.ceil((now - tick.at) / tick.everyMs));
  const total = Math.round((tick.at + missed * tick.everyMs - now) / MINUTE_MS);
  if (total < 1) return "Next tick in less than a minute";
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return "Next tick in about " + [hours && hours + " h", minutes && minutes + " min"].filter(Boolean).join(" ");
}

/**
 * Writes changed limits ({factoryRuns, lanes}; null means the default) over the ones defaults.json sets. Answers the error, or "".
 * With `waiting`, it outlasts a restart (ask-server.ts): a repeated write sets the same limits again.
 * @param {{ factoryRuns?: number | null, lanes?: number | null }} change
 * @param {typeof fetch} [request]
 * @param {() => void} [waiting]
 */
export async function saveLimits(change, request = fetch, waiting) {
  const read = await askServer("/api/concurrency", { cache: "no-store" }, { request, waiting });
  if (!read.ok) return read.error;
  const view = read.body;
  // A server from before these fields cannot say what a write would drop.
  if (!Array.isArray(view.problems) || !Array.isArray(view.set)) return "the UI server is older than this page; restart it, then save again";
  // The write merges into the stored limits and keeps whatever is there, so a broken value must be fixed first, not saved over.
  const broken = view.problems.filter(line => line.startsWith("concurrency"));
  if (broken.length) return "fix defaults.json first: " + broken.join("; ");
  // The server merges the change into the limits defaults.json already holds under the file's lock, so a save
  // running at the same time keeps its own limit instead of this page replacing the whole key from what it read.
  const wrote = await askServer("/api/concurrency", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ concurrency: change, merge: true }) }, { request, waiting });
  return wrote.ok ? "" : wrote.error;
}
