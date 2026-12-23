// The models an operator picked lately, per project, kept in the browser's storage so the model menu opens on them.
export const RECENT_MODELS_MAX = 5;

const key = project => "temmo.models.recent:" + (project || "");

/** The browser's storage; undefined on the server or where it is blocked. */
export function modelStore() {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}

/** The project's recent picks as {harness, model}, newest first; unreadable storage gives []. */
export function recentModels(storage, project) {
  try {
    const list = JSON.parse(storage?.getItem(key(project)) || "[]");
    return Array.isArray(list) ? list.filter(item => typeof item?.harness === "string" && typeof item?.model === "string" && item.model) : [];
  } catch {
    return [];
  }
}

/** Puts a pick first for the project, once, and keeps the newest RECENT_MODELS_MAX. */
export function rememberModel(storage, project, choice) {
  if (!choice?.harness || !choice?.model) return;
  const rest = recentModels(storage, project).filter(item => item.harness !== choice.harness || item.model !== choice.model);
  try {
    storage?.setItem(key(project), JSON.stringify([{ harness: choice.harness, model: choice.model }, ...rest].slice(0, RECENT_MODELS_MAX)));
  } catch {
    // Full or blocked storage: the menu opens on the configured default.
  }
}
