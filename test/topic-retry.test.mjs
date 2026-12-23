// A slow start can outlast the first read of a project's topics; the other projects' counts must not wait 30 s for the retry.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { broadcastTopic, loadProjects } from "../lib/config.ts";
import { scaleTimeout } from "../lib/test-timeouts.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const READ_MS = 200;
// Not scaled for slow machines: it must stay under the 30 s wait this test guards against.
const SOON_MS = 20_000;

test("a start that outlasts the topic reads still counts another project's question within seconds", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-topic-retry-");
  const names = ["first", "second"];
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  for (const name of names) mkdirSync(path.join(home, name));
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"),
    JSON.stringify(names.map(project => ({ root: path.join(home, project), project, url: fake.url, peers: "claude" }))));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: String(READ_MS) };
  fake.inject(broadcastTopic("second"), JSON.stringify({ v: 1, kind: "approval", from: "claude", harness: "claude",
    id: "abcdef123456", tool: "Review", summary: "Publish the draft", expiresAt: Date.now() + 120_000 }));
  const reads = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    const request = fetch(url, init);
    if (String(url).includes("poll=1")) reads.push(request);
    return request;
  });
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  t.after(() => ui.close());
  const first = reads.slice();
  const blocked = Date.now() + 5 * scaleTimeout(READ_MS);
  while (Date.now() < blocked);
  // The page opens once the timed-out reads have failed.
  const settled = await Promise.allSettled(first);
  assert.ok(settled.length && settled.every(read => read.status === "rejected"), "the start outlasts every first read");
  await setImmediate();
  let states = 0;
  const state = await stateWhere(ui, "project=first&view=project", data => { states += 1; return data.attention === 1; }, undefined, SOON_MS);
  assert.ok(states > 1, "the first reads failed, so the first state had no count");
  assert.equal(state.projectAttention, 0, "the question is the other project's");
});
