// The projects this browser opened last, newest first: the order of the phone's project row and Projects page.
export const RECENT_KEY = "temmo:recent-projects";
export const RECENT_MAX = 20;

// A private window can refuse even the property read.
function browserStorage() {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}

/** A list kept in storage; one that is full, refused or holds something else reads as empty and drops the write. */
export function createRecent(storage = browserStorage()) {
  const read = () => {
    try {
      const ids = JSON.parse(storage?.getItem(RECENT_KEY) || "[]");
      return Array.isArray(ids) ? ids.filter(id => typeof id === "string" && id) : [];
    } catch { return []; }
  };
  return {
    read,
    /** Puts a project first. */
    open(project) {
      if (!project) return;
      try { storage?.setItem(RECENT_KEY, JSON.stringify([project, ...read().filter(id => id !== project)].slice(0, RECENT_MAX))); } catch {}
    },
    /** Sign-out: project names must not stay for the next person on this device. */
    clear() { try { storage?.removeItem(RECENT_KEY); } catch {} },
  };
}

export const recentProjects = createRecent();
