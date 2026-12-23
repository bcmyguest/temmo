// The rows and fields of a /api/events state that changed since the last frame: built on the server, applied in the page.

export const STATE_CHANGES = "temmo.state-changes";
export const STATE_FRAME = "temmo.state-frame";
// Objects whose own fields are compared one by one, because they hold a long list of rows.
const NESTED = new Set(["tasks"]);

// Sessions in two projects can share an address, so the project is part of a row's key.
const rowKey = row => typeof row?.id === "string" ? (row.project ?? "") + " " + row.id : null;

/** A list's rows by key, or null when a row has no id or two rows share one; such a field is sent whole. */
function keyed(list) {
  if (!Array.isArray(list)) return null;
  const rows = new Map();
  for (const row of list) {
    const key = rowKey(row);
    if (key === null || rows.has(key)) return null;
    rows.set(key, row);
  }
  return rows;
}

const nests = (name, value) => NESTED.has(name) && value !== null && typeof value === "object" && !Array.isArray(value);
const slashed = name => name.includes("/");

/** What a path cannot name: which fields are nested, and any field with "/" in its name. When it changes, the state is sent whole. */
const shapeOf = state => JSON.stringify(Object.entries(state).filter(([name, value]) => slashed(name) || nests(name, value)).map(([name, value]) => slashed(name) ? [name, value] : name));

function* fields(state) {
  for (const [name, value] of Object.entries(state)) {
    if (slashed(name)) continue;
    if (!nests(name, value)) yield [name, value];
    else for (const [inner, item] of Object.entries(value)) yield [name + "/" + inner, item];
  }
}

/** A state as text per field and per row, to compare the next state with; it holds no reference to the state. */
export function indexState(state) {
  const index = new Map();
  index.shape = shapeOf(state);
  for (const [path, value] of fields(state)) {
    if (value === undefined) continue;
    const rows = keyed(value);
    index.set(path, rows ? new Map([...rows].map(([key, row]) => [key, JSON.stringify(row)])) : JSON.stringify(value));
  }
  return index;
}

function rowChanges(before, after, list) {
  const gone = [...before.keys()].filter(key => !after.has(key));
  const put = list.filter(row => before.get(rowKey(row)) !== after.get(rowKey(row)));
  // Where the page would leave each row by itself: kept rows in place, new rows last.
  const kept = new Map([...[...before.keys()].filter(key => after.has(key)), ...[...after.keys()].filter(key => !before.has(key))].map((key, at) => [key, at]));
  const order = [...after.keys()].map(key => kept.get(key));
  const moved = order.some((from, at) => from !== at);
  if (!gone.length && !put.length && !moved) return null;
  return { ...(put.length ? { put } : {}), ...(gone.length ? { gone } : {}), ...(moved ? { order } : {}) };
}

/** What turns the state behind `before` into `state`, whose index is `after`; null when nothing changed. */
export function stateChanges(before, after, state) {
  if (before.shape !== after.shape) return { state };
  const values = new Map(fields(state));
  const set = {}, rows = {}, drop = [...before.keys()].filter(path => !after.has(path));
  for (const [path, now] of after) {
    const then = before.get(path);
    if (then instanceof Map && now instanceof Map) {
      const changed = rowChanges(then, now, values.get(path));
      if (changed) rows[path] = changed;
    } else if (then !== now) set[path] = values.get(path);
  }
  if (!drop.length && !Object.keys(set).length && !Object.keys(rows).length) return null;
  return { set, rows, drop };
}

function applyRows(list, { put = [], gone = [], order }) {
  const rows = keyed(list);
  if (!rows) throw new Error("A changed list has no rows to change");
  for (const key of gone) rows.delete(key);
  for (const row of put) rows.set(rowKey(row), row);
  const next = [...rows.values()];
  return order ? order.map(at => next[at]) : next;
}

/** The state after `changes`; unchanged rows and fields keep their identity, and `state` itself is not changed. */
export function applyChanges(state, { state: whole, set = {}, rows = {}, drop = [] }) {
  if (whole) return whole;
  const next = { ...state };
  const copied = new Set();
  // The object that holds a path's field, copied once, and the field's name in it.
  const at = path => {
    const cut = path.indexOf("/");
    if (cut < 0) return [next, path];
    const outer = path.slice(0, cut), inner = path.slice(cut + 1);
    if (!copied.has(outer)) { copied.add(outer); next[outer] = { ...next[outer] }; }
    return [next[outer], inner];
  };
  for (const path of drop) { const [holder, name] = at(path); delete holder[name]; }
  for (const [path, value] of Object.entries(set)) { const [holder, name] = at(path); holder[name] = value; }
  for (const [path, changed] of Object.entries(rows)) { const [holder, name] = at(path); holder[name] = applyRows(holder[name], changed); }
  return next;
}
