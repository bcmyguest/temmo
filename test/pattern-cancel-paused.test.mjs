// A project pause lets a running run finish, so a run whose roles hand off in a circle goes on; the operator's cancel must still end it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EventType } from "@ag-ui/core";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { runCli } from "../lib/cli.ts";
import { loadConfig } from "../lib/config.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { setProjectPaused } from "../lib/project-pause.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const BUDGET_MS = 20_000;

test("a looping run goes on while the project is paused, and pattern cancel ends it", async (t) => {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "claude,operator,runner" };
  const cfg = loadConfig(env, { cwd: base.root });
  t.after(() => rmSync(base.home, { recursive: true, force: true }));
  t.after(() => fake.close());
  const git = (...args) => execFileSync("git", ["-C", base.root, ...args], { env, stdio: "ignore" });
  git("init");
  git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
  mkdirSync(join(base.home, ".config", "temmo"), { recursive: true });
  writeFileSync(join(base.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [], patternNudges: 0 }));
  await saveTeamText(cfg, "loop", `digraph loop {
    ping [agent=claude, prompt="Serve"];
    pong [agent=claude, prompt="Return"];
    ping -> pong [on="over"];
    pong -> ping [on="over"];
    ping -> done [on="end"];
  }`, env, {});
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const open = claude.open;
  claude.open = (options, context) => open(options, {
    ...context,
    emit: (event) => context.emit(event.type === EventType.TEXT_MESSAGE_CHUNK ? { ...event, delta: 'PATTERN_ADVANCE {"event":"over"}' } : event),
  });
  const { runner } = makeRunner({ ...base, env, cfg }, [claude]);
  await runner.boot();
  t.after(() => runner.stop());
  const control = await listenControl(runner, runnerSocket(env));
  t.after(() => control.close());

  const { id } = await startRun(cfg, "loop", "Rally", env);
  setProjectPaused(cfg, true);
  const rallies = () => runStatus(cfg, id).handoffs.length;
  const before = rallies();
  await until(() => rallies() > before + 2, "the loop to go on while paused", BUDGET_MS);
  const err = [];
  const code = await runCli(["pattern", "cancel", id, "looping"], { env: { ...env, TEMMO_PEER: "operator" }, agent: false, readStdin: async () => "", stdout: { write() {} }, stderr: { write: (text) => { err.push(text); } } });
  assert.equal(code, 0, err.join(""));
  assert.deepEqual([runStatus(cfg, id).status, runStatus(cfg, id).error], ["failed", "operator: looping"]);
  const after = rallies();
  await until(() => claude.calls.some((call) => call.op === "close"), "the role sessions to close", BUDGET_MS);
  assert.equal(rallies(), after, "no handoff follows the cancel");
});
