// A page's state is built in one synchronous pass that asks for the same files again and again: the project list,
// session records, runs, tasks. Inside a pass each is read once; the next pass reads anew, so nothing here goes stale.
import { readJson } from "./store.ts";

let pass: Map<string, unknown> | null = null;

/** Runs a synchronous build whose shared reads happen once. A pass inside a pass joins it. */
export function onePass<T>(build: () => T): T {
  if (pass) return build();
  pass = new Map();
  try { return build(); } finally { pass = null; }
}

/** One read, kept until the pass ends; outside a pass it always reads. Callers share the value and must not change it. */
export function readOnce<T>(key: string, read: () => T): T {
  if (!pass) return read();
  if (!pass.has(key)) pass.set(key, read());
  return pass.get(key) as T;
}

/** readJson, once a pass. */
export const readJsonOnce = <T>(file: string) => readOnce(file, () => readJson<T>(file));
