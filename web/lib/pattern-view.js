// Pattern list, inspect and run views: which actions a listed entry allows, and what a run can take next.
export const SCOPE_LABELS = { "built-in": "built-in", global: "global", project: "project", team: "team", other: "other project" };

/** Delete is offered for the project's own patterns and teams: the server's removable flag (global teams live in teams.json). */
export function canDelete(pattern) {
  return pattern.removable === true;
}

/** Built-in, global, and another project's team copy into this project. */
export function canCopy(source) {
  return source === "built-in" || source === "global" || source === "other";
}

/** The events the active role of a run can send, in handoff order. Empty once the run is not running. */
export function pendingEvents(run) {
  if (run?.status !== "running") return [];
  return (run.definition?.handoffs ?? []).filter(handoff => handoff.from === run.active).map(handoff => handoff.on);
}

/** Runs of one pattern, newest first (listRuns order is kept). */
export function runsOf(runs, name) {
  return (runs ?? []).filter(run => run.pattern === name);
}

/** One line per handoff for the run log. */
export function handoffLine(handoff) {
  return `${handoff.seq}. ${handoff.from} → ${handoff.to} "${handoff.on}"${handoff.override ? " (operator)" : ""}`;
}

/** A handoff's identity: from, to and the event. A graph edge has the same three fields, so it keys the same way. */
export function handoffKey(handoff) {
  return `${handoff.from}\n${handoff.to}\n${handoff.on}`;
}

/** How many times each handoff (from, to, on) fired in a run; returns a counter for one handoff. */
export function firedCounts(run) {
  const counts = new Map();
  for (const handoff of run?.handoffs ?? []) {
    const key = handoffKey(handoff);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (handoff) => counts.get(handoffKey(handoff)) ?? 0;
}

/** The harness:model a role instance runs on now: its last failover's target, else the role's own. */
export function instanceLabel(run, role, index) {
  const moved = (run?.failovers ?? []).filter(item => item.role === role.id && item.index === index).at(-1);
  if (moved) return moved.to;
  return role.model ? `${role.harness}:${role.model}` : role.harness;
}

/** The harness:model choices for a switch: every model the lists offer, except the one the instance already runs on. */
export function switchChoices(models, current) {
  return Object.entries(models ?? {})
    .flatMap(([harness, list]) => (Array.isArray(list) ? list : []).map(model => `${harness}:${model}`))
    .filter(label => label !== current);
}

/** A role instance's address: the run's instances, with instance 0 from the sessions map for runs begun before instances. */
function addressOf(run, role, index) {
  return run.instances?.[role]?.[index] ?? (index === 0 ? run.sessions?.[role] ?? "" : "");
}

/**
 * A run's state on its graph. `live` maps each role running now to its instances, `{ index, address }` by index (empty once the run is not running).
 * `path` maps each handoff's edge key to the seqs it fired at, in log order. `latest` is the edge key of the newest handoff, null before any.
 */
export function runOverlay(run) {
  const live = new Map();
  const path = new Map();
  let latest = null;
  if (!run) return { live, path, latest };
  if (run.status === "running") {
    for (const token of [...(run.live ?? [])].sort((a, b) => a.index - b.index)) {
      const holders = live.get(token.role) ?? [];
      holders.push({ index: token.index, address: addressOf(run, token.role, token.index) });
      live.set(token.role, holders);
    }
  }
  let newest = -Infinity;
  for (const handoff of run.handoffs ?? []) {
    const key = handoffKey(handoff);
    path.set(key, [...(path.get(key) ?? []), handoff.seq]);
    if (handoff.seq > newest) { newest = handoff.seq; latest = key; }
  }
  return { live, path, latest };
}

/** A role's live instances on its node: each index and the first four characters of its address id ("0·bbbb 1·dddd"). */
export function liveLine(holders) {
  return (holders ?? []).map(({ index, address }) => `${index}·${(address.split("#").pop() || "–").slice(0, 4)}`).join(" ");
}
