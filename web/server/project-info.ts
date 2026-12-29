// What the Project info sheet shows, and the display names the operator gives projects. A name is only a label: topics,
// paths, task stores and addresses use the project id.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { stateDir } from "../../lib/config.ts";
import { readJson, updateJson } from "../../lib/store.ts";

export const PROJECT_NAME_MAX = 60;
const NAMES_FILE = "project-names.json";
const GIT_TIMEOUT_MS = 5000;
// Control, bidirectional and other invisible format characters, the two Unicode line breaks, and letters drawn blank.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu;
// A mark with no letter before it. Marks on a letter stay: Hindi, Thai, Hebrew and others need them.
const LOOSE_MARKS = /(^|\s)\p{M}+/gu;
// Accents stacked until they cover the lines around the name: a letter keeps 2 general ones, or 4 marks of any kind.
const STACKED_ACCENTS = /(\p{Script=Inherited}{2})\p{Script=Inherited}+/gu;
const STACKED_MARKS = /(\p{M}{4})\p{M}+/gu;
const UNSAFE_IN_REMOTE = /[\s\p{Cc}]/u;
// Like git, an scp-style remote has a colon before its first slash; user info ends at the last "@" before that slash.
const SCP_WITH_USER = /^[^/]*@([^:/@]+:[^@]+)$/;

export type ProjectInfo = { id: string; name: string; root?: string; remote?: string; branch?: string; hosted?: true };

/** A display name as one plain line of at most PROJECT_NAME_MAX characters, or "". */
export function cleanProjectName(value: unknown): string {
  if (typeof value !== "string") return "";
  const shown = value.replace(/\s+/g, " ").replace(HIDDEN, "").normalize("NFC");
  const line = shown.replace(LOOSE_MARKS, "$1").replace(STACKED_ACCENTS, "$1").replace(STACKED_MARKS, "$1").replace(/\s+/g, " ").trim();
  return Array.from(line).slice(0, PROJECT_NAME_MAX).join("").trim();
}

function namesFile(env: NodeJS.ProcessEnv): string {
  return join(stateDir(env), NAMES_FILE);
}

function validNames(value: unknown): Map<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return new Map();
  return new Map(Object.entries(value).map(([id, name]): [string, string] => [id, cleanProjectName(name)]).filter(([id, name]) => name && name !== id));
}

/** Display names by project id; empty when the file is missing or damaged. */
export function projectNames(env: NodeJS.ProcessEnv): Map<string, string> {
  return validNames(readJson(namesFile(env)));
}

/** Saves one project's display name and returns it; an empty name, or the id itself, resets to the id. */
export function setProjectName(env: NodeJS.ProcessEnv, id: string, value: string): string {
  const name = cleanProjectName(value);
  const saved = updateJson<Record<string, string>>(namesFile(env), current => {
    const names = validNames(current);
    if (name && name !== id) names.set(id, name);
    else names.delete(id);
    return Object.fromEntries(names);
  });
  return Object.hasOwn(saved, id) ? saved[id] : "";
}

/** A remote URL without user info, query or fragment; "" when it cannot be read safely. */
export function publicRemote(remote: string): string {
  const text = remote.trim();
  if (UNSAFE_IN_REMOTE.test(text)) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (url.pathname.includes("@")) return "";
      return url.host || url.protocol === "file:" ? `${url.protocol}//${url.host}${url.pathname}` : "";
    } catch { return ""; }
  }
  if (text.includes("::") || text.includes("://")) return "";
  return text.includes("@") ? SCP_WITH_USER.exec(text)?.[1] ?? "" : text;
}

function git(root: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise(resolve => {
    execFile("git", args, { cwd: root, env, timeout: GIT_TIMEOUT_MS, encoding: "utf8" }, (error, stdout) => resolve(error ? "" : stdout.trim()));
  });
}

/** One project's sheet; root, remote and branch are read from its clone and are "" when unknown. */
export async function projectInfo(id: string, root: string, env: NodeJS.ProcessEnv): Promise<ProjectInfo> {
  const [remote, head] = root ? await Promise.all([
    git(root, ["config", "--local", "--get", "remote.origin.url"], env),
    git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], env),
  ]) : ["", ""];
  return { id, name: projectNames(env).get(id) ?? "", root, remote: publicRemote(remote), branch: head.replace(/^origin\//, "") };
}
