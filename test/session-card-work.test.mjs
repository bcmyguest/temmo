// Home session cards carry cached git totals and turn cost from addressed usage records.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { appendTurnUsage, turnRecords } from "../lib/turn-usage.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { turnCostFromUsage, workFromNumstat } from "../web/server/session-card-work.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { createUi } from "../web/server/ui.ts";
import { stateWhere } from "./helpers/ui-stream.mjs";

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.error, undefined, String(r.error));
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

const self = () => {
  const text = readFileSync("/proc/self/stat", "utf8");
  return { pid: process.pid, start: text.slice(text.lastIndexOf(")") + 2).split(" ")[19] };
};

test("workFromNumstat totals files and lines", () => {
  assert.deepEqual(workFromNumstat("2\t1\ta.ts\n0\t3\tb.ts\n"), { files: 2, insertions: 2, deletions: 4 });
  assert.deepEqual(workFromNumstat(""), { files: 0, insertions: 0, deletions: 0 });
});

test("turnCostFromUsage groups addressed records and skips the rest", () => {
  const address = "claude#0123456789abcdef";
  const sample = { key: "m", role: "main", model: "m", tok: { input: 10, cw5: 0, cw1: 0, cacheRead: 2, output: 5 } };
  const rows = [
    ...turnRecords(new Map([["m", sample]]), { harness: "claude", model: "m", ts: 100, run: null, node: null, pr: null, address }),
    ...turnRecords(new Map([["m", sample]]), { harness: "claude", model: "m", ts: 200, run: null, node: null, pr: null, address }),
    ...turnRecords(new Map([["m", sample]]), { harness: "claude", model: "m", ts: 300, run: null, node: null, pr: null }),
  ];
  assert.deepEqual(turnCostFromUsage(rows, address), { turns: 2, lastTurnTokens: 17 });
  assert.deepEqual(turnCostFromUsage(rows, "claude#ffffffffffffffff"), {});
});

test("a session snapshot gains work after the checkout and usage are known", async (t) => {
  const home = tempDir(t, "temmo-card-work-");
  const root = join(home, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  git(root, "checkout", "-q", "-b", "work");
  writeFileSync(join(root, "touch.txt"), "one\n");
  git(root, "add", "touch.txt");
  git(root, "commit", "-q", "-m", "change");

  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const config = join(home, ".config", "temmo");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "projects.json"), JSON.stringify([{ v: 1, project: "demo", root, url: fake.url, peers: ["claude"] }]));
  const stateDir = join(home, "state");
  const envExtra = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data") };
  const id = "44444444-0000-4000-8000-000000000001";
  const label = sessionLabel(id);
  const address = "claude#" + label;
  const claude = { ...loadConfig(peerEnv(fake, { peer: "claude", stateDir, TEMMO_PEERS: "claude", ...envExtra })), session: label };
  await recordSession(claude, { id, cwd: root, harness: "claude", event: "SessionStart", proc: self() });
  mkdirSync(join(stateDir, claude.project), { recursive: true });
  appendTurnUsage(join(stateDir, claude.project, "turn-usage.jsonl"), turnRecords(
    new Map([["m", { key: "m", role: "main", model: "m", tok: { input: 1, cw5: 0, cw1: 0, cacheRead: 0, output: 2 } }]]),
    { harness: "claude", model: "m", ts: 1, run: null, node: null, pr: null, address },
  ));

  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator", stateDir, TEMMO_PEERS: "claude", ...envExtra })), env: { ...process.env, ...envExtra, TEMMO_STATE_DIR: stateDir } });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });

  const first = await stateWhere(ui, "view=sessions", d => d.sessions?.[0]?.work?.files === 1, ctrl.signal, 15_000);
  assert.equal(first.sessions[0].work.insertions, 1);
  assert.equal(first.sessions[0].work.turns, 1);
  assert.equal(first.sessions[0].work.lastTurnTokens, 3);

  writeFileSync(join(root, "touch.txt"), "one\nmore\n");
  git(root, "add", "touch.txt");
  git(root, "commit", "-q", "-m", "more");
  const second = await stateWhere(ui, "view=sessions", d => d.sessions?.[0]?.work?.insertions === 2, ctrl.signal, 15_000);
  assert.equal(second.sessions[0].id, address);
  assert.equal(second.sessions[0].work.files, 1);
});
