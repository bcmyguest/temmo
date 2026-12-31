/**
 * When threads began to close by themselves on this machine (docs/threads.md "Closing"). The UI server and the runner
 * close only what finished after it; tools/backfill-thread-parents.mjs --close takes what was finished before.
 */
import { join } from "node:path";
import { stateDir } from "./config.ts";
import { readJson, updateJson } from "./store.ts";

type Since = { at?: unknown };
const timeOf = (value: Since | undefined): number => (typeof value?.at === "number" && value.at > 0 ? value.at : 0);

/** Where the moment is kept: closing-since.json under the state dir. */
export const sinceFile = (env: NodeJS.ProcessEnv = process.env): string => join(stateDir(env), "closing-since.json");

/** The recorded moment in ms, or undefined before the first start. */
export const readClosingSince = (env: NodeJS.ProcessEnv = process.env): number | undefined => timeOf(readJson<Since>(sinceFile(env))) || undefined;

/** The recorded moment, set to now when there is none. A lost file starts again now, so it never closes old threads. */
export function closingSince(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): number {
  return readClosingSince(env) ?? timeOf(updateJson<Since>(sinceFile(env), (current) => (timeOf(current) ? current as Since : { at: now })));
}
