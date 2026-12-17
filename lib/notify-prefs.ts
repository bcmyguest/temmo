// Push notification switches: which types of Web Push go out, and which projects send none. Stored in notify.json
// in the config dir beside alerts.json; the alert level still applies on top of these.
import { join } from "node:path";
import { configDir } from "./config.ts";
import { readJson, writeJson } from "./store.ts";

/** Push types with an emitter today. decision covers approvals, choice cards and questions; message covers direct replies. */
export const NOTIFY_TYPES: string[] = ["decision", "message"];

export type NotifyPrefs = { off: string[]; muted: string[] };
export type NotifyChange = { type?: unknown; on?: unknown; project?: unknown; mute?: unknown };

/** The switch a push kind (approval, choice, question, message) falls under. */
export function notifyType(kind: string): string {
  return kind === "message" ? "message" : "decision";
}

/** Whether a push of this kind from this project goes out under the stored switches. */
export function pushWanted(prefs: NotifyPrefs, project: string, kind: string): boolean {
  return !prefs.muted.includes(project) && !prefs.off.includes(notifyType(kind));
}

function prefsFile(env: NodeJS.ProcessEnv): string {
  return join(configDir(env), "notify.json");
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];

/** The stored switches; unknown types and non-string projects are dropped, a missing or unreadable file reads as all on. */
export function readNotifyPrefs(env: NodeJS.ProcessEnv = process.env): NotifyPrefs {
  const stored = readJson<{ off?: unknown; muted?: unknown }>(prefsFile(env));
  return { off: strings(stored?.off).filter((type) => NOTIFY_TYPES.includes(type)), muted: [...new Set(strings(stored?.muted))] };
}

const refuse = (message: string): never => { throw Object.assign(new Error(message), { status: 400 }); };

/** Applies one change, {type, on} or {project, mute}, and stores the result atomically; throws 400 on a bad change. */
export function writeNotifyPrefs(env: NodeJS.ProcessEnv, change: NotifyChange): NotifyPrefs {
  const prefs = readNotifyPrefs(env);
  if (change.type !== undefined) {
    if (!NOTIFY_TYPES.includes(change.type as string)) refuse("Notification type must be " + NOTIFY_TYPES.join(", "));
    if (typeof change.on !== "boolean") refuse("on must be true or false");
    const type = change.type as string;
    prefs.off = change.on ? prefs.off.filter((item) => item !== type) : [...new Set([...prefs.off, type])];
  } else if (change.mute !== undefined) {
    if (typeof change.project !== "string" || !change.project) refuse("A project to mute is required");
    if (typeof change.mute !== "boolean") refuse("mute must be true or false");
    const project = change.project as string;
    prefs.muted = change.mute ? [...new Set([...prefs.muted, project])] : prefs.muted.filter((item) => item !== project);
  } else {
    refuse("Give {type, on} or {project, mute}");
  }
  writeJson(prefsFile(env), prefs);
  return prefs;
}
