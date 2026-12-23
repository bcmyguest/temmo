// An @<agent> tag for a configured ACP agent (lib/acp-agents.ts) starts a runner session, as @pi does: the agent has
// no CLI start argv.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";

test("an @gemini tag reaches the runner as a folder start with the post as prompt", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-acp-tag-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gemini"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "gemini"), 0o755);
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x" };
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true, mode: 0o700 });
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [{ name: "gemini", command: "gemini" }] }), { mode: 0o600 });
  const starts = [];
  const ui = createUi({
    cfg: loadConfig(env), env, models: async () => ({ claude: ["opus"] }),
    runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "gemini#52ac1bb835c92ab4" } }; } }),
  });
  t.after(() => ui.close());

  const sent = await ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body: "@gemini fix the flaky test" }),
  }), "send").then((r) => r.json());
  assert.match(sent.detail, /@gemini starting/);
  assert.equal(starts.length, 1, "the tag start reached the runner");
  assert.deepEqual({ harness: starts[0].harness, place: starts[0].place, prompt: starts[0].prompt, model: starts[0].model }, { harness: "gemini", place: "folder", prompt: "@gemini fix the flaky test", model: undefined });
});
