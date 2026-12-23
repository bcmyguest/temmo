// What the factory control says: state names, the one-line status and its times, read in the plan's own timezone.

export const FACTORY_STATES = [
  ["off", "Off", "No factory runs start and no tick work."],
  ["draining", "Draining", "Running work finishes and approved PRs merge. No new run, session or thread starts, so a PR that still needs a review run waits."],
  ["running", "Running", "The factory starts runs up to its cap."],
  ["scheduled", "Scheduled", "Running inside the window, off outside it."],
];
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const stateLabel = state => FACTORY_STATES.find(([id]) => id === state)?.[1] || "Off";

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
