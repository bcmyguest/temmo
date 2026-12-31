// The entries a project's own menu holds: what its tab row does not show. Tasks and Factory are tabs; settings are not here.

/**
 * The project's menu entries in order. A nav entry names the selection to open; a run entry names what the
 * page does (archive asks first, info opens the info sheet, a project action posts it). managed is false for
 * an auto-created project, which has no actions.
 */
export function projectEntries({ project, teams = 0, inactive = 0, managed = false }) {
  const nav = (id, label, level, count) => ({ id, label, count, nav: { project, level } });
  return [
    nav("chat", "Project chat", "project"),
    nav("teams", "Teams", "patterns", teams),
    nav("sessions", "All sessions", "session"),
    nav("history", "History", "compactions"),
    { id: "archive", label: "Archive inactive…", count: inactive, disabled: inactive === 0, run: "archive" },
    { id: "info", label: "Project info", run: "info" },
    ...(managed ? [
      { id: "outcome", label: "Request an outcome", run: "action", path: "request-outcome" },
      { id: "close", label: "Close project", run: "action", path: "close" },
      { id: "delete", label: "Delete project", run: "action", path: "delete", destructive: true },
    ] : []),
  ];
}
