// The snapshot's quickOpen field: every shown project's threads, each with its sidebar group and shown status.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { loadProjects } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ID = (n) => "th_" + String(n).padStart(16, "0");

function memoryStore(threads) {
  const find = (id) => threads.find((t) => t.id === id);
  return {
    list: async (project, { archived = false } = {}) => threads.filter((t) => archived || t.status !== "archived"),
    get: async (id) => find(id),
    update: async (id) => find(id),
    sync: async () => ({ assigned: [], created: 0 }),
    create: async () => threads[0], moveSession: async (id) => find(id), attachPr: async (id) => find(id), detachPr: async (id) => find(id),
  };
}

test("quickOpen lists both projects' threads with their group and shown status", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-quick-open-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  for (const name of ["alpha", "beta"]) mkdirSync(path.join(home, name));
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify(["alpha", "beta"].map(project =>
    ({ root: path.join(home, project), project, url: fake.url, peers: "claude" }))));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const now = Date.now();
  const stores = {
    alpha: memoryStore([
      { id: ID(1), project: "alpha", title: "Alpha work", branch: "feat/alpha", status: "active", sessions: [], updatedAt: now - 1000, prs: [{ number: 12, state: "open", url: "x" }] },
      { id: ID(2), project: "alpha", title: "Old alpha", status: "archived", sessions: [], updatedAt: now },
    ]),
    beta: memoryStore([
      // A pinned thread whose only session is gone: the sidebar files it under Pinned, but it is done.
      { id: ID(3), project: "beta", title: "Pinned done", status: "active", pinned: true, sessions: ["claude#0000000000000009"], updatedAt: now - 2000 },
    ]),
  };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env, threadClient: (cfg) => stores[cfg.project] });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "project=alpha", d => d.quickOpen?.length === 3, ctrl.signal);
  const rows = Object.fromEntries(data.quickOpen.map(row => [row.id, row]));
  assert.deepEqual(rows[ID(1)], { project: "alpha", id: ID(1), title: "Alpha work", branch: "feat/alpha", group: "active", shown: "active", updatedAt: now - 1000, prs: [{ number: 12, state: "open" }] });
  assert.deepEqual([rows[ID(2)].project, rows[ID(2)].group], ["alpha", "archived"]);
  assert.deepEqual([rows[ID(3)].project, rows[ID(3)].group, rows[ID(3)].shown], ["beta", "pinned", "settled"]);
});
