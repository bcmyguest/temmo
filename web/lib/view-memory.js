// View state that outlives a remount: composer drafts per conversation, each page's scroll, view and expanded groups.
// Drafts also live in localStorage and views in sessionStorage, because a phone drops a background tab and its memory with it.
export const MEMORY_MAX = 200;
export const DRAFT_PREFIX = "temmo:draft:";
export const DRAFT_SAVE_MS = 300;
export const VIEWS_KEY = "temmo:views";
export const VIEWS_SAVE_MS = 300;
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** One conversation's draft key: project chat and activity share project + "", a session's views share its address. */
export function conversationKey(project, session = "") {
  return JSON.stringify([project || "", session || ""]);
}

/** A bounded Map: setting an empty value deletes it, and the oldest key drops past max. */
export function createMemory(max = MEMORY_MAX) {
  const map = new Map();
  return {
    get: (key, fallback) => map.has(key) ? map.get(key) : fallback,
    set(key, value) {
      map.delete(key);
      if (value === undefined || value === "") return;
      map.set(key, value);
      if (map.size > max) map.delete(map.keys().next().value);
    },
    delete: key => map.delete(key),
    clear: () => map.clear(),
    entries: () => [...map],
    get size() { return map.size; },
  };
}

// The browser's own storage; a private window can refuse even the property read.
function browserStorage(name = "localStorage") {
  try { return typeof window === "undefined" ? undefined : window[name]; } catch { return undefined; }
}

/**
 * A memory whose text also survives a reload. Each draft has its own storage key, so two tabs never overwrite each
 * other's conversations. Writes wait DRAFT_SAVE_MS after the last edit; flush() writes at once. A storage that is
 * full or refused leaves the drafts in memory.
 */
export function createDrafts({ storage = browserStorage(), max = MEMORY_MAX, now = Date.now } = {}) {
  const memory = createMemory(max);
  const dirty = new Set();
  let timer;
  const quietly = work => { try { return work(); } catch { return undefined; } };
  const keys = () => quietly(() => Array.from({ length: storage?.length ?? 0 }, (_, at) => storage.key(at)).filter(key => key?.startsWith(DRAFT_PREFIX))) ?? [];
  const saved = keys().map(key => {
    const row = quietly(() => JSON.parse(storage.getItem(key)));
    return { key, text: row?.text, at: row?.at };
  }).sort((a, b) => (a.at || 0) - (b.at || 0));
  const usable = saved.filter(row => typeof row.text === "string" && row.text && now() - row.at < DRAFT_MAX_AGE_MS).slice(-max);
  for (const row of saved) if (!usable.includes(row)) quietly(() => storage.removeItem(row.key));
  for (const row of usable) memory.set(row.key.slice(DRAFT_PREFIX.length), row.text);

  function flush() {
    clearTimeout(timer);
    for (const key of dirty) {
      const text = memory.get(key, "");
      quietly(() => text ? storage?.setItem(DRAFT_PREFIX + key, JSON.stringify({ text, at: now() })) : storage?.removeItem(DRAFT_PREFIX + key));
    }
    dirty.clear();
  }
  return {
    get: memory.get,
    set(key, value) {
      memory.set(key, value);
      dirty.add(key);
      clearTimeout(timer);
      // A cleared draft was sent or discarded, so it must not come back after a crash.
      if (!value) return flush();
      timer = setTimeout(flush, DRAFT_SAVE_MS);
    },
    flush,
    /** Sign-out: the next person on this device must not read them. */
    clear() {
      clearTimeout(timer);
      dirty.clear();
      memory.clear();
      for (const key of keys()) quietly(() => storage.removeItem(key));
    },
  };
}

/** A memory of where the operator was, which a reload of the same tab keeps. */
export function createViews({ storage = browserStorage("sessionStorage"), max = MEMORY_MAX } = {}) {
  const memory = createMemory(max);
  let timer;
  try { for (const [key, value] of JSON.parse(storage?.getItem(VIEWS_KEY) || "[]")) memory.set(key, value); } catch {}
  function flush() {
    clearTimeout(timer);
    try { storage?.setItem(VIEWS_KEY, JSON.stringify(memory.entries())); } catch {}
  }
  return {
    get: memory.get,
    set(key, value) {
      memory.set(key, value);
      clearTimeout(timer);
      timer = setTimeout(flush, VIEWS_SAVE_MS);
    },
    flush,
    /** Sign-out: project names must not stay for the next person on this device. */
    clear() {
      clearTimeout(timer);
      memory.clear();
      try { storage?.removeItem(VIEWS_KEY); } catch {}
    },
  };
}

export const drafts = createDrafts();
export const views = createViews();
// pagehide is the last event a phone reliably fires before it drops the page.
if (typeof window !== "undefined") window.addEventListener?.("pagehide", () => { drafts.flush(); views.flush(); });
