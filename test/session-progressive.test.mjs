// A long Sessions list paints active cards first; a short list still arrives whole on the first frame.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, loadProjects, sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse, stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { pageSessions } from "../web/server/session-pages.ts";

const base = "http://127.0.0.1:8795";

async function sessionsUi(t, count) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-progressive-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = {
    HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude", TEMMO_PEERS: "claude",
  };
  for (let i = 0; i < count; i++) {
    const id = `55555555-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const cfg = { ...loadConfig({ ...env, TEMMO_SESSION: sessionLabel(id) }), session: sessionLabel(id) };
    await recordSession(cfg, { id, cwd: root, harness: "claude", event: "SessionStart", name: "Session " + i });
  }
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  return ui;
}

test("the active page keeps a child listed before its parent", () => {
  const cards = [
    { id: "grand", parent: "child" },
    { id: "child", parent: "parent" },
    { id: "parent", online: true },
    ...Array.from({ length: 40 }, (_, i) => ({ id: "idle-" + i })),
  ];
  const page = pageSessions(cards, 0, "active");
  assert.deepEqual(page.sessions.map(card => card.id), ["grand", "child", "parent"]);
  assert.equal(page.sessionsPending, true);
});

test("a short sessions list is complete on the first state frame", async (t) => {
  const ui = await sessionsUi(t, 3);
  const data = await stateWhere(ui, "project=demo&view=sessions", state => state.sessions?.length === 3);
  assert.equal(data.sessionsPending, undefined);
});

test("a long sessions list sends the active page first, then the rest", async (t) => {
  const ui = await sessionsUi(t, 45);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const response = ui.events(new Request(`${base}/api/events?project=demo&view=sessions`, { signal: ctrl.signal }));
  let first;
  let full;
  for await (const { event, data } of sse(response, ctrl.signal)) {
    if (event !== "state") continue;
    if (!first) first = data;
    if (data.sessions?.length === 45 && !data.sessionsPending) { full = data; break; }
  }
  assert.ok(first?.sessionsPending, "the first frame says more sessions are coming");
  assert.ok(first.sessions.length < 45, "the first frame leaves the idle cards for the next frame");
  assert.equal(first.projectCounts.demo.inactive, 45, "counts cover every card before the rest arrive");
  assert.equal(full.sessions.length, 45);
});
