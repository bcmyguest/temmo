// Home and Recent progress open at once: a shared push gives each stream its own state.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, loadProjects } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const TOPIC = broadcastTopic("demo");
const HOME = "view=home";
const PROGRESS = "view=home&progress=1";
const DEADLINE_MS = 30_000;

async function lab(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-progress-shared-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  const post = body => fake.inject(TOPIC, encodeEnvelope("msg", { from: "claude", session: "aabbccddeeff0011", to: "all", ts: new Date().toISOString(), body, progress: true, priority: "fyi" }));
  return { ui, post };
}

// Opens a stream and returns a function that reads states until one passes the check.
function open(t, ui, query) {
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const updates = sse(ui.events(new Request(`http://127.0.0.1:8795/api/events?${query}`, { signal })), signal);
  t.after(() => updates.return());
  return async check => {
    for (;;) {
      const { value, done } = await updates.next();
      if (done) throw new Error(`the ${query} stream ended before the state it waited for`);
      if (value.event === "problem") throw new Error(value.data.error);
      if (value.event === "state" && check(value.data)) return value.data;
    }
  };
}

for (const order of [[HOME, PROGRESS], [PROGRESS, HOME]]) {
  test(`${order[0]} opened before ${order[1]}: a new milestone reaches Recent progress only`, async t => {
    const { ui, post } = await lab(t);
    const readers = new Map();
    for (const query of order) {
      const read = open(t, ui, query);
      await read(state => state.sessionsPending !== true);
      readers.set(query, read);
    }
    post("Tests pass.");
    // The first state that counts the post comes from the push both streams share.
    const posted = state => state.harnesses.some(item => item.id === "claude" && item.lastMessageAt > 0);
    const [home, progress] = await Promise.all([HOME, PROGRESS].map(query => readers.get(query)(posted)));
    assert.deepEqual(progress.progress?.map(item => item.body), ["Tests pass."]);
    assert.equal(home.progress, undefined, "Home does not ask for the milestones");
  });
}
