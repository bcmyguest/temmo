// The open session's facts for the chat header's details sheet: its folder, its sandbox and the whole task. Unknown facts are left out.
import { basename, isAbsolute, join } from "node:path";
import { builderSandbox } from "../../lib/builder/state.ts";
import { stripControl } from "../../lib/format.ts";
import { planView, type LimitPlanView } from "../../lib/limit-plan.ts";
import { sessionSandbox } from "../../lib/session-box.ts";
import type { readOwned } from "../../lib/sessions/registry.ts";
import { UNTITLED } from "../../lib/threads.ts";
import { readJson } from "../../lib/store.ts";

type Cfg = { stateDir: string; project: string };
type Owned = NonNullable<ReturnType<typeof readOwned>>;
type ThreadTitle = { title?: string; leadSession?: string; sessions?: string[] };
export type SessionDetails = { cwd?: string; sandboxName?: string; task?: string; limitPlan?: LimitPlanView };

const PATH_MAX = 4096;
const TASK_MAX = 20_000;
const RUN_TITLE = /^run \S+$/;
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The sandbox a runner-held session runs in; "" when it runs on the host. */
export function ownedSandbox(project: string, harness: string, owned: Owned): string {
  if (owned.place !== "openshell") return "";
  if (owned.builder) return builderSandbox(String(owned.builder));
  return sessionSandbox({ harness, project, patternRun: String(owned.patternRun ?? ""), cwd: String(owned.cwd ?? "") });
}

/** The prompt a thread's title was cut from, else the title: a later prompt never passes for the task. */
export function taskText(title = "", prompt = ""): string {
  const start = flat(title);
  return start && flat(prompt).startsWith(start) ? prompt.trim() : title;
}

/** Folder, sandbox and task of one session, each only when known. */
export function sessionDetails(cfg: Cfg, address: string, owned: Owned | null, threads: ThreadTitle[] = [], prompt = ""): SessionDetails {
  const cwd = readJson<{ cwd?: unknown }>(join(cfg.stateDir, cfg.project, "registry", address + ".json"))?.cwd;
  const sandboxName = owned?.address === address ? ownedSandbox(cfg.project, address.split("#")[0], owned) : "";
  // A thread is titled for its lead: another member's own task is not recorded.
  const thread = threads.find(item => item.leadSession === address);
  // A thread nobody named carries a placeholder, its run's id or its folder's name, which says nothing about the task.
  const named = thread?.title && thread.title !== UNTITLED && !RUN_TITLE.test(thread.title) && !(typeof cwd === "string" && thread.title === basename(cwd));
  const task = named ? taskText(thread.title, prompt) : "";
  // The open wait-for-reset plan, so the composer can say when the session continues by itself.
  const limitPlan = planView(cfg, address);
  return {
    ...(typeof cwd === "string" && isAbsolute(cwd) ? { cwd: stripControl(cwd).slice(0, PATH_MAX) } : {}),
    ...(sandboxName ? { sandboxName } : {}),
    ...(task ? { task: stripControl(task).slice(0, TASK_MAX) } : {}),
    ...(limitPlan ? { limitPlan } : {}),
  };
}
