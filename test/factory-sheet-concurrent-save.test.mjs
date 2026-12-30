// Two operators saving the factory sheet's limits at the same time: each save must keep the limit the other one set.
// The fault: the page merged the limits it had read into its own write, so the later write replaced the whole
// "concurrency" key and dropped the earlier save's limit. The server now merges under the file's lock.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { saveLimits } from "../web/lib/factory-state.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-concurrent-save-root-");
  const xdg = tempDir(t, "temmo-concurrent-save-xdg-");
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  writeFileSync(path.join(xdg, "temmo", "defaults.json"), JSON.stringify({ factory: true }, null, 2) + "\n");
  const cfg = loadConfig(env);
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  const defaults = path.join(xdg, "temmo", "defaults.json");
  const request = (url, init = {}) => ui.concurrency(new Request(base + url, { ...init, headers: { Origin: base, ...init.headers } }));
  return { request, read: () => JSON.parse(readFileSync(defaults, "utf8")) };
}

test("two people saving at once keep both limits", async (t) => {
  const { request, read } = await setup(t);
  // Alice's write waits at the gate until Bob has read the limits and saved his, so both saves run at the same time.
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const alicesRequest = async (url, init) => {
    if (init?.method === "PUT") await gate;
    return request(url, init);
  };
  const alice = saveLimits({ factoryRuns: 2 }, alicesRequest);
  // Bob reads the limits before Alice's write lands: his page cannot know about her run limit yet.
  assert.equal(await saveLimits({ lanes: 5 }, request), "");
  release();
  assert.equal(await alice, "");
  assert.deepEqual(read().concurrency, { factoryRuns: 2, lanes: 5 }, "the later save keeps the earlier one's limit");
  assert.equal(read().factory, true, "the rest of defaults.json is left as it was");
});
