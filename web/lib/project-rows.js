// The project switcher's rows: each project with what is happening in it, so switching needs no visit first.
// The counts come from the snapshot's projectCounts and projectQuiet and each project's waiting count (web/server/ui.ts).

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
