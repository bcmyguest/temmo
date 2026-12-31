// A host start's purpose reaches the registry through its hook (docs/threads.md "Purpose").
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));

test("a host start hands its purpose to the session's first hook", async (t) => {
  const home = tempDir(t, "temmo-purpose-host-");
  startInFolder(home);
  const root = join(home, "demo"), bin = join(home, "bin"), config = join(home, ".config", "temmo");
  for (const dir of [root, bin, config]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "claude"), 0o755);
  writeFileSync(join(config, "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = { HOME: home, PATH: bin, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_STATE_DIR: join(home, "state") };
  const seen = [];
  const run = (_file, _args, options) => {
    seen.push(options.env);
    const child = Object.assign(new EventEmitter(), { unref() {} });
    setImmediate(() => child.emit("exit", 0, null));
    return child;
  };
  const cfg = { project: "demo", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  await startSession(cfg, { harness: "claude", prompt: "hi", purpose: "Check the login fix", env, run, waitMs: 1000 });
  await startSession(cfg, { harness: "claude", prompt: "hi", env: { ...env, TEMMO_PURPOSE: "the starter's own" }, run, waitMs: 1000 });
  assert.equal(seen[0].TEMMO_PURPOSE, "Check the login fix");
  assert.equal(seen[1].TEMMO_PURPOSE, undefined);

  const hookEnv = { ...env, PATH: process.env.PATH, TEMMO_URL: "http://127.0.0.1:9", TEMMO_PROJECT: "demo", TEMMO_PEER: "claude", TEMMO_TIMEOUT_MS: "500", TEMMO_ACTIVITY: "off", TEMMO_PURPOSE: seen[0].TEMMO_PURPOSE };
  const result = spawnSync(process.execPath, [HOOK, "--host", "claude"], { env: hookEnv, input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "s-1", cwd: root }), encoding: "utf8" });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(listSessions(loadConfig(hookEnv, { cwd: root }))[0]?.purpose, "Check the login fix");
});
