// Opening Home or Sessions builds the state once, however many frames carry it: counted in reads of the session registry.
import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, loadProjects, sessionLabel } from "../lib/config.ts";
import { recordSession, writeOwned } from "../lib/sessions/registry.ts";
import { writeStore } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const SESSIONS = 60;
const OWNED = 12;
// The project list, the runner's session records, the pattern runs and the task store.
const SHARED = /\/(projects\.json|owned\/[^/]+\.json|pattern-runs\/.+\.json|tasks\/[^/]+\.json)$/;

test("a long Home list pages its first frame from one state", { timeout: 30_000 }, async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-open-work-"), root = path.join(home, "project"), state = path.join(home, "state");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: state,
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude", TEMMO_PEERS: "claude" };
  for (let n = 0; n < SESSIONS; n++) {
    const id = `55555555-0000-4000-8000-${String(n).padStart(12, "0")}`, session = sessionLabel(id);
    await recordSession({ ...loadConfig({ ...env, TEMMO_SESSION: session }), session }, { id, cwd: root, harness: "claude", event: "SessionStart", name: "Session " + n });
  }
  for (let n = 0; n < OWNED; n++) {
    const label = sessionLabel(`55555555-0000-4000-8000-${String(n).padStart(12, "0")}`);
    writeOwned(loadConfig(env), { label, address: "claude#" + label, status: "idle", harness: "claude" });
  }
  writeStore(path.join(home, "data", "temmo", "tasks", "demo.json"), { v: 1, tasks: [{ id: "a", title: "A", status: "decided", blockers: [], progress: [], created: 1, updated: 1 }] });
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());

  const real = fs.readFileSync;
  let files = new Map();
  fs.readFileSync = (file, ...rest) => { files.set(String(file), (files.get(String(file)) ?? 0) + 1); return real(file, ...rest); };
  syncBuiltinESMExports();
  t.after(() => { fs.readFileSync = real; syncBuiltinESMExports(); });
  const framesOf = async view => {
    files = new Map();
    const signal = AbortSignal.timeout(20_000), sent = [];
    const updates = sse(ui.events(new Request("http://127.0.0.1:8795/api/events?" + view, { signal })), signal);
    for await (const { event, data } of updates) if (event === "state") { sent.push(data); if (!data.sessionsPending) break; }
    return { sent, files };
  };
  const paged = await framesOf("view=home"), whole = await framesOf("view=home&history=1");
  assert.deepEqual(paged.sent.map(data => [data.sessions.length < SESSIONS, Boolean(data.sessionsPending)]), [[true, true], [false, false]]);
  assert.equal(paged.sent.at(-1).sessions.length, SESSIONS);
  assert.equal(whole.sent.length, 1);
  const registry = view => [...view.files].filter(([file]) => /claude#[^/]+\.json$/.test(file)).reduce((sum, [, count]) => sum + count, 0);
  assert.ok(registry(whole) >= SESSIONS, `${registry(whole)} registry reads`);
  assert.equal(registry(paged), registry(whole), "two frames read the registry as often as one");

  const again = [...paged.files].filter(([file, count]) => count > 1 && SHARED.test(file)).map(([file, count]) => `${path.basename(file)} x${count}`);
  assert.deepEqual(again, [], "the records every part of the page asks for are read once");
  assert.ok([...paged.files.keys()].filter(file => SHARED.test(file)).length >= OWNED + 2);
});
