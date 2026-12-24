// The project switcher's rows: each project with what is happening in it, so switching needs no visit first.
// The counts come from the snapshot's projectCounts and projectQuiet and each project's waiting count (web/server/ui.ts).

const ROW_RECENT = 4;

/**
 * One row per project, in the server's order: id, whether new work is paused, how many sessions are running a live
 * turn, how many are idle, how many are held, failed or offline (quiet, only when there are any), and how many decisions wait on the operator. A project whose counts the
 * snapshot does not carry (a failed project) reads 0 running and 0 inactive rather than undefined.
 */
export function projectRows(projects = [], projectCounts = {}, projectQuiet = {}) {
  return projects.map(project => {
    const counts = projectCounts[project.id] || {};
    return {
      id: project.id,
      paused: project.paused === true,
      running: Number.isFinite(counts.running) ? counts.running : 0,
      inactive: Number.isFinite(counts.inactive) ? counts.inactive : 0,
      waiting: Number.isFinite(project.waiting) ? project.waiting : 0,
      ...(Object.keys(projectQuiet[project.id] || {}).length ? { quiet: projectQuiet[project.id] } : {}),
    };
  });
}

/**
 * What a project row says about its agents, in one short line: "3 running", "1 running · 2 idle · 3 offline", "2 idle",
 * or "" when the project has no session at all. Running wins the space, because that is what the operator opens the
 * switcher to find.
 */
export function projectSummary(row) {
  if (!row) return "";
  const parts = [];
  if (row.running > 0) parts.push(row.running + " running");
  if (row.inactive > 0) parts.push(row.inactive + " idle");
  const { afk = 0, failed = 0, offline = 0 } = row.quiet || {};
  if (afk > 0) parts.push(afk + " on hold");
  if (failed > 0) parts.push(failed + " failed");
  if (offline > 0) parts.push(offline + " offline");
  return parts.join(" · ");
}

/**
 * The groups of the phone's Projects page: the ones waiting on the operator, the ones opened last (newest first), and
 * the others by name. A project stands in the first group it fits. query keeps the names holding every word of it.
 */
export function projectGroups(rows, recent = [], query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byName = rows.filter(row => words.every(word => row.id.toLowerCase().includes(word))).sort((a, b) => a.id.localeCompare(b.id));
  const waiting = byName.filter(row => row.waiting > 0).sort((a, b) => b.waiting - a.waiting);
  const opened = recent.map(id => byName.find(row => row.id === id && !row.waiting)).filter(Boolean);
  return { waiting, opened, others: byName.filter(row => !row.waiting && !opened.includes(row)) };
}

/** The project buttons above the phone's bar, as ids: every project that waits, then the ROW_RECENT opened last. */
export function rowOrder(rows, recent = []) {
  const { waiting, opened } = projectGroups(rows, recent);
  return [...waiting, ...opened.slice(0, ROW_RECENT)].map(row => row.id);
}

/** An order already on screen, without the projects that left and with the picked one, which goes first when it was missing. */
export function keepRow(order, rows, picked = "") {
  const here = order.filter(id => rows.some(row => row.id === id));
  return picked && !here.includes(picked) && rows.some(row => row.id === picked) ? [picked, ...here] : here;
}
