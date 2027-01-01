// Auto-deploy waits while a pattern run is being started, for a bounded time. Scratch state only.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deploy, START_HOLD_MS } from "../lib/land-cli.ts";
import { STARTING_MAX_MS, startingRuns } from "../lib/starting-runs.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const T0 = Date.parse("2026-12-05T15:06:00.000Z");
const MIN = 60_000;
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

function host(t) {
  const root = realpathSync(tempDir(t, "deploy-start-hold-"));
  const env = { TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_RUNNER_SOCKET: join(root, "no.sock") };
  assert.ok(env.TEMMO_STATE_DIR.startsWith(realpathSync(tmpdir())), "the state folder is scratch");
  const dir = join(root, "host");
  const runs = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(join(dir, "lib"), { recursive: true });
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(dir, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  writeFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({ at: new Date(T0 - 60 * MIN).toISOString(), status: "deployed", line: "deployed", deployed: OLD }));
  const save = (id, fields = {}) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({
    id, pattern: "factory", runner: true, status: "running", live: [{ role: "pm", index: 0 }], sessions: {}, instances: {}, handoffs: [], startedAt: T0, ...fields,
  }));
  return { dir, env, head: OLD, save };
}

// One auto-deploy check at clock.now; wait advances the fake clock.
async function tick(h, clock, turns = []) {
  const events = [];
  const run = async (file, argv) => {
    if (file === "git") {
      if (argv[0] === "symbolic-ref") return ok("main\n");
      if (argv[0] === "merge") h.head = NEW;
      if (argv[0] === "rev-parse") return ok(`${argv[1] === "HEAD" ? h.head : NEW}\n`);
    }
    if (file === "systemd-run") events.push("restart");
    return ok();
  };
  let output = "";
  await deploy(["--if-moved"], {
    env: h.env, run, hostCheckout: h.dir, npm: ["npm"], nodePath: "/usr/bin/node",
    out: { write: (m) => { output += m; } }, err: { write: (m) => { output += m; } }, publish: async () => {},
    inflight: async () => turns, drain: { hold: async () => true, release: async () => {} },
    now: () => clock.now, wait: async (ms) => { clock.now += ms; },
  });
  return { output, restarted: events.includes("restart") };
}

test("auto-deploy waits for a run that is starting and restarts at the next check", async (t) => {
  const h = host(t);
  const clock = { now: T0 + 9000 };
  h.save("run4start");
  const first = await tick(h, clock);
  assert.equal(first.output, "deferred: 1 run starting (run4start) since 2026-12-05T15:06:09.000Z\n");
  assert.equal(first.restarted, false);
  h.save("run4start", { sessions: { pm: "claude#a" } });
  clock.now += 5 * MIN;
  const second = await tick(h, clock);
  assert.equal(second.restarted, true, second.output);
});

test("the line names turns and starting runs together", async (t) => {
  const h = host(t);
  h.save("run4start");
  const { output } = await tick(h, { now: T0 }, ["claude#a"]);
  assert.equal(output, "deferred: 1 turn(s) in flight (claude#a), 1 run starting (run4start) since 2026-12-05T15:06:00.000Z\n");
});

test("a stuck start stops counting after its limit", async (t) => {
  const h = host(t);
  h.save("run4stuck");
  assert.deepEqual(startingRuns(h.env, T0 + STARTING_MAX_MS - 1), ["run4stuck"]);
  assert.deepEqual(startingRuns(h.env, T0 + STARTING_MAX_MS), []);
  assert.equal((await tick(h, { now: T0 + STARTING_MAX_MS })).restarted, true);
});

test("one start after another cannot hold an update past the bound", async (t) => {
  const h = host(t);
  const clock = { now: T0 };
  let result;
  do {
    // A new run is always a minute into its start.
    h.save("run4again", { startedAt: clock.now + 10 * MIN });
    result = await tick(h, clock);
    if (!result.restarted) clock.now += 5 * MIN;
  } while (!result.restarted && clock.now < T0 + 120 * MIN);
  assert.ok(clock.now - T0 <= START_HOLD_MS + 5 * MIN, `restarted ${(clock.now - T0) / MIN} minutes after the first check`);
});

test("only a live role with no session yet, in a running run, counts as starting", async (t) => {
  const h = host(t);
  h.save("run4done", { status: "done" });
  h.save("run4ready", { sessions: { pm: "claude#a" } });
  h.save("run4hand", { startedAt: T0 - 60 * MIN, live: [{ role: "dev", index: 0 }], sessions: { pm: "claude#a" }, handoffs: [{ seq: 1, at: T0 - MIN }] });
  h.save("run4redo", { startedAt: T0 - 60 * MIN, restartedAt: T0 - MIN });
  assert.deepEqual(startingRuns(h.env, T0).sort(), ["run4hand", "run4redo"]);
});
