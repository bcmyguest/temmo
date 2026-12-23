// A state directory at the operator's scale (2026-12-23): 98 tasks, 149 threads, 171 sessions here and 439 elsewhere, 20 runs with long handoff logs.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, sessionLabel } from "../../lib/config.ts";
import { writeState } from "../../lib/state.ts";
import { addTask, taskStoreFile, writeStore } from "../../lib/tasks.ts";
import { createUi } from "../../web/server/ui.ts";
import { peerEnv } from "./env.mjs";
import { startFakeNtfy } from "./fake-ntfy.mjs";
import { tempDir } from "./tmp.mjs";

const HOUR = 3_600_000;
const PROJECTS = [["demo", 171], ["second", 220], ["third", 219]];
export const addressOf = (project, index) => "claude#" + sessionLabel(`${project}-${index}`);
const words = n => "a sentence about the change ".repeat(Math.ceil(n / 28)).slice(0, n);

/** `ui` over the fixture, plus `writeSession(index, fields)` and `writeRun(index, fields)` to change one row. */
export async function payloadFixture(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-payload-"), stateDir = join(home, "state"), now = Date.now();
  const env = name => ({ ...peerEnv(fake, { peer: "claude", stateDir, TEMMO_PROJECT: name, TEMMO_PEERS: "claude,codex" }),
    HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), TEMMO_DISPATCH: "off" });
  const cfgs = PROJECTS.map(([name]) => loadConfig(env(name)));
  const writeSession = (index, fields = {}, project = "demo") => {
    const id = addressOf(project, index);
    writeState(join(stateDir, project, "registry", id + ".json"), { id, sessionId: `${project}-${index}`, name: "Session number " + index, cwd: join(home, project),
      harness: "claude", model: "claude-opus-5-5", seenAt: now - HOUR - index * 60_000, ...fields });
  };
  for (const [project, count] of PROJECTS) for (let index = 0; index < count; index++) writeSession(index, {}, project);

  const doc = { v: 1, tasks: [] };
  for (let index = 0; index < 98; index++) addTask(doc, { id: "task-" + index, title: "Task number " + index + " " + words(50), detail: words(580), status: index % 3 ? "done" : "decided", priority: "P2" }, now - index * HOUR);
  const store = taskStoreFile("demo", env("demo"));
  mkdirSync(dirname(store), { recursive: true });
  writeStore(store, doc);

  const runs = join(stateDir, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  const roles = ["lead", "implementer", "reviewer"].map(id => ({ id, harness: "claude", skill: words(300) }));
  const writeRun = (index, fields = {}) => writeFileSync(join(runs, `payloadrun${index}.json`), JSON.stringify({
    id: "payloadrun" + index, pattern: "fix-and-review", status: "done", task: words(200), active: "lead", startedAt: now - index * HOUR,
    definition: { roles, handoffs: [{ from: "lead", to: "implementer", on: "scope", required: false }, { from: "implementer", to: "reviewer", on: "review", required: false }] },
    sessions: { lead: addressOf("demo", index) }, live: [], handoffs: Array.from({ length: 12 }, (_, seq) => ({ seq, from: "lead", to: "implementer", on: "scope", at: now, note: words(2400) })), ...fields }));
  for (let index = 0; index < 20; index++) writeRun(index);

  const threads = Array.from({ length: 149 }, (_, index) => ({ id: "th_" + String(index).padStart(16, "0"), project: "demo", title: "Thread number " + index + " " + words(30), titleSource: "prompt",
    sessions: [addressOf("demo", index)], leadSession: addressOf("demo", index), status: "active", worktree: join(home, "demo"), place: "folder", createdAt: now - HOUR * index, updatedAt: now - HOUR * index }));
  const client = cfg => ({ list: async () => cfg.project === "demo" ? threads : [], sync: async () => ({}) });
  const ui = createUi({ projects: cfgs, env: env("demo"), threadClient: client });
  t.after(() => ui.close());
  return { ui, stateDir, writeSession, writeRun };
}
