// A cached full Home or Sessions list stays on screen when the reconnect's first frame is only the active page.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, loadProjects, sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createStreamViews } from "../web/lib/stream-views.js";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";

test("a pending page updates active cards and keeps the cached full list", () => {
  const views = createStreamViews();
  const send = views.connect("project=demo&view=home");
  send("state", { sessions: [{ id: "live" }, { id: "idle" }], project: "demo" });
  const held = send("state", { sessions: [{ id: "live", online: true }, { id: "new" }], sessionsPending: true, project: "demo", mode: "off" });
  assert.deepEqual(held.data.sessions.map(card => card.id), ["live", "idle", "new"]);
  assert.equal(held.data.sessions[0].online, true);
  assert.equal(held.data.sessionsPending, undefined);
  assert.equal(held.data.mode, "off");
  assert.deepEqual(views.restore("project=demo&view=home").data.sessions.map(card => card.id), ["live", "idle", "new"]);
  const full = send("state", { sessions: [{ id: "live" }, { id: "idle" }, { id: "gone" }] });
  assert.deepEqual(full.data.sessions.map(card => card.id), ["live", "idle", "gone"]);
});

test("the first visit still renders the pending page", () => {
  const views = createStreamViews();
  const first = views.connect("project=demo&view=sessions")("state", { sessions: [{ id: "live" }], sessionsPending: true });
  assert.equal(first.data.sessionsPending, true);
  assert.deepEqual(first.data.sessions.map(card => card.id), ["live"]);
});

test("a long Home list sends the active page first, then the rest", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-page-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = {
    HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude", TEMMO_PEERS: "claude",
  };
  for (let i = 0; i < 45; i++) {
    const id = `66666666-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const cfg = { ...loadConfig({ ...env, TEMMO_SESSION: sessionLabel(id) }), session: sessionLabel(id) };
    await recordSession(cfg, { id, cwd: root, harness: "claude", event: "SessionStart", name: "Session " + i });
  }
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const response = ui.events(new Request(`${base}/api/events?project=demo&view=home`, { signal: ctrl.signal }));
  let first;
  let full;
  for await (const { event, data } of sse(response, ctrl.signal)) {
    if (event !== "state") continue;
    if (!first) first = data;
    if (data.sessions?.length === 45 && !data.sessionsPending) { full = data; break; }
  }
  assert.ok(first?.sessionsPending, "the first Home frame says more sessions are coming");
  assert.ok(first.sessions.length < 45, "the first Home frame leaves the idle cards for the next frame");
  assert.equal(full.sessions.length, 45);
});
