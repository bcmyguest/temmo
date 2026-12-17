// The snapshot's jump rows (docs/phone-ui.md "Jump to a thread"): one slim row per thread, its group worked out on the
// server from the same reads as the project's attention count.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";

async function stateWhere(ui, query, check, signal) {
  const response = ui.events(new Request(`${base}/api/events?${query}`, { signal }));
  for await (const { event, data } of sse(response)) {
    if (event === "problem") throw new Error(data.error);
    if (event === "state" && check(data)) return data;
  }
  throw new Error("stream ended");
}

function memoryThreads(list) {
  const find = id => list.find(thread => thread.id === id) || list[0];
  return {
    list: async () => list, sync: async () => ({}), get: async id => find(id), create: async () => list[0], update: async id => find(id),
    moveSession: async id => find(id), attachPr: async id => find(id), detachPr: async id => find(id),
    messages: async () => ({ events: [], more: false }), listeners: async () => [],
  };
}

test("the snapshot's jump rows carry only project, id, title, branch, PR numbers, updatedAt, attention and group", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-jump-ui-");
  const folder = path.join(home, "app");
  mkdirSync(folder);
  const env = peer => ({ ...peerEnv(fake, { peer, stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex" }), HOME: home });
  const cfg = { ...loadConfig(env("claude")), session: sessionLabel("ended-1") };
  await recordSession(cfg, { id: "ended-1", cwd: folder, harness: "claude", event: "SessionEnd" });
  const ended = "claude#" + cfg.session;
  const operator = loadConfig(env("operator"));
  const threads = [
    { id: "th_00000000000000d1", project: operator.project, title: "Ended work", branch: "lane/ended", sessions: [ended], leadSession: ended,
      status: "active", worktree: folder, createdAt: 1, updatedAt: 2, prs: [{ number: 41, state: "open", url: "https://example.invalid/41" }] },
    { id: "th_00000000000000d2", project: operator.project, title: "Shelved", sessions: [], status: "archived", createdAt: 1, updatedAt: 3 },
  ];
  const ui = createUi({ cfg: operator, env: env("operator"), threadClient: () => memoryThreads(threads), start: async () => ({ status: "starting" }) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const state = await stateWhere(ui, "project=" + operator.project, data => (data.jump || []).length === 2, ctrl.signal);
  const byId = Object.fromEntries(state.jump.map(row => [row.id, row]));
  assert.deepEqual(byId.th_00000000000000d1, { project: operator.project, id: "th_00000000000000d1", title: "Ended work", branch: "lane/ended", prs: [41], updatedAt: 2, attention: 0, group: "done" });
  assert.deepEqual(byId.th_00000000000000d2, { project: operator.project, id: "th_00000000000000d2", title: "Shelved", prs: [], updatedAt: 3, attention: 0, group: "done" });
});
