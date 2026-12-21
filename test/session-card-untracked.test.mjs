// An untracked file counts on the Home card, because git diff against the base leaves it out.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { createUi } from "../web/server/ui.ts";
import { stateWhere } from "./helpers/ui-stream.mjs";

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.status, 0, r.stderr);
}

test("a session snapshot counts an untracked file", async (t) => {
  const home = tempDir(t, "temmo-card-untracked-");
  const root = join(home, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  git(root, "checkout", "-q", "-b", "work");
  writeFileSync(join(root, "touch.txt"), "one\n");
  git(root, "add", "touch.txt");
  git(root, "commit", "-q", "-m", "change");
  writeFileSync(join(root, "extra.txt"), "a\nb\n");

  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const config = join(home, ".config", "temmo");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "projects.json"), JSON.stringify([{ v: 1, project: "demo", root, url: fake.url, peers: ["claude"] }]));
  const stateDir = join(home, "state");
  const envExtra = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data") };
  const id = "44444444-0000-4000-8000-000000000002";
  const label = sessionLabel(id);
  const claude = { ...loadConfig(peerEnv(fake, { peer: "claude", stateDir, TEMMO_PEERS: "claude", ...envExtra })), session: label };
  const text = readFileSync("/proc/self/stat", "utf8");
  await recordSession(claude, { id, cwd: root, harness: "claude", event: "SessionStart", proc: { pid: process.pid, start: text.slice(text.lastIndexOf(")") + 2).split(" ")[19] } });

  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator", stateDir, TEMMO_PEERS: "claude", ...envExtra })), env: { ...process.env, ...envExtra, TEMMO_STATE_DIR: stateDir } });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });

  const snap = await stateWhere(ui, "view=sessions", d => d.sessions?.[0]?.work?.files === 2, ctrl.signal, 15_000);
  assert.equal(snap.sessions[0].work.insertions, 3);
});
