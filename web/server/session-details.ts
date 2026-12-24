// The open session's facts for the chat header's details sheet: its folder, its sandbox and the whole task. Unknown facts are left out.
import { basename, isAbsolute, join } from "node:path";
import { builderSandbox } from "../../lib/builder/state.ts";
import { stripControl } from "../../lib/format.ts";
import { harnessSandboxName, teamSandboxName } from "../../lib/sandbox.ts";
import type { readOwned } from "../../lib/sessions/registry.ts";
import { UNTITLED } from "../../lib/threads.ts";
import { readJson } from "../../lib/store.ts";

type Cfg = { stateDir: string; project: string };
type Owned = NonNullable<ReturnType<typeof readOwned>>;
type ThreadTitle = { title?: string; leadSession?: string; sessions?: string[] };
export type SessionDetails = { cwd?: string; sandboxName?: string; task?: string };

const PATH_MAX = 4096;
const TASK_MAX = 20_000;
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The sandbox a runner-held session runs in; "" when it runs on the host. */
export function sessionSandbox(project: string, harness: string, owned: Owned): string {
  if (owned.place !== "openshell") return "";
  if (owned.builder) return builderSandbox(String(owned.builder));
  return harness === "cursor" && owned.patternRun ? teamSandboxName(project, String(owned.patternRun)) : harnessSandboxName(harness, project);
}

/** The prompt a thread's title was cut from, else the title: a later prompt never passes for the task. */
export function taskText(title = "", prompt = ""): string {
  const start = flat(title);
  return start && flat(prompt).startsWith(start) ? prompt.trim() : title;
}

/** Folder, sandbox and task of one session, each only when known. */
export function sessionDetails(cfg: Cfg, address: string, owned: Owned | null, threads: ThreadTitle[] = [], prompt = ""): SessionDetails {
  const cwd = readJson<{ cwd?: unknown }>(join(cfg.stateDir, cfg.project, "registry", address + ".json"))?.cwd;
  const sandboxName = owned?.address === address ? sessionSandbox(cfg.project, address.split("#")[0], owned) : "";
  const thread = threads.find(item => item.sessions?.includes(address));
  // A thread nobody named carries a placeholder or its folder's name, which says nothing about the task.
  const named = thread?.title && thread.title !== UNTITLED && !(typeof cwd === "string" && thread.title === basename(cwd));
  const task = named ? taskText(thread.title, thread.leadSession === address ? prompt : "") : "";
  return {
    ...(typeof cwd === "string" && isAbsolute(cwd) ? { cwd: stripControl(cwd).slice(0, PATH_MAX) } : {}),
    ...(sandboxName ? { sandboxName } : {}),
    ...(task ? { task: stripControl(task).slice(0, TASK_MAX) } : {}),
  };
}
