// An @session post in the project chat is published twice: the broadcast, and a direct copy whose
// mentionOf names that broadcast. An owned session must take the post once (docs/messaging.md).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

function setup(t, fake) {
  const home = tempDir(t, "temmo-mention-runner-");
  startInFolder(home);
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
  };
  return { env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
}

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("an @session mention and its direct copy reach an owned session once", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(t, fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0,
  });
  await runner.boot();
  t.after(async () => { await runner.stop(); await fake.close(); });
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
  await until(() => runner.get(session).status === "idle", "idle");
  const label = sessionLabel(nativeId);
  const body = `@codex#${label} run the checks`;
  const broadcast = await fake.inject("temmo-demo--to--all", JSON.stringify({
    v: 1, kind: "msg", from: "operator", to: "all", ts: new Date().toISOString(), body,
  }));
  await fake.inject("temmo-demo--to--codex", JSON.stringify({
    v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true,
    mentionedIn: "all", mentionOf: broadcast.id, ts: new Date().toISOString(), body,
  }));
  const hits = () => adapter.calls.filter((c) => (c.op === "send" || c.op === "steer") && String(c.text).includes(body));
  await until(() => hits().length >= 1, "the mention");
  const end = Date.now() + 1000;
  while (Date.now() < end && hits().length < 2) await new Promise((r) => setTimeout(r, 10));
  assert.equal(hits().length, 1, `delivered ${hits().length} times: ${JSON.stringify(hits().map((c) => c.op))}`);
});
