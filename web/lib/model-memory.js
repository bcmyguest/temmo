// The models an operator picked lately, per project, kept in the browser's storage so the model menu opens on them.
export const RECENT_MODELS_MAX = 5;

const key = project => "temmo.models.recent:" + (project || "");

/** The project's recent picks, newest first; anything unreadable or unstored gives []. */
export function recentModels(storage, project) {
  try {
    const list = JSON.parse(storage?.getItem(key(project)) || "[]");
    return Array.isArray(list) ? list.filter(item => typeof item?.harness === "string" && typeof item?.model === "string" && item.model) : [];
  } catch {
    return [];
  }
}

/** Puts a pick first for the project, without repeating it, and keeps the newest RECENT_MODELS_MAX. */
export function rememberModel(storage, project, choice) {
  if (!choice?.harness || !choice?.model) return;
  const rest = recentModels(storage, project).filter(item => item.harness !== choice.harness || item.model !== choice.model);
  try {
    storage?.setItem(key(project), JSON.stringify([{ harness: choice.harness, model: choice.model }, ...rest].slice(0, RECENT_MODELS_MAX)));
  } catch {
    // Storage can be full or blocked; the menu then just opens on the default.
  }
}
