// A wrong env in one test deleted the operator's chat history (2026-12-31): npm test kept the real HOME, and nothing refused it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hermeticGit } from "./helpers/global-setup.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIVE = userInfo().homedir;
const PROBE = `import { test } from "node:test";
import { appendFileSync } from "node:fs";
// A stand-in for the network, set before the code loads, so even unguarded code sends nothing to the live bus.
const asked = [];
globalThis.fetch = async (url) => { asked.push(String(url)); return new Response("{}"); };
const { configDir, loadConfig, stateDir } = await import(${JSON.stringify(path.join(ROOT, "lib/config.ts"))});
const { publish } = await import(${JSON.stringify(path.join(ROOT, "lib/messaging.ts"))});
const say = (name, run) => { let value; try { value = run(); } catch (error) { value = "refused: " + error.message; } appendFileSync(process.env.PROBE_OUT, JSON.stringify([name, value]) + "\\n"); };
const live = ${JSON.stringify(LIVE)};
// Opens nothing: it says which history folder a server given this config would open.
const history = (cfg) => "opens the history in " + cfg.stateDir;
test("probe", async () => {
  say("no env", () => { const cfg = loadConfig(); return [cfg.stateDir, cfg.url, cfg.token]; });
  say("config", () => configDir());
  say("real HOME, own state", () => loadConfig({ HOME: live, TEMMO_STATE_DIR: process.env.PROBE_DIR }).stateDir);
  say("own HOME, real state", () => stateDir({ HOME: process.env.PROBE_DIR, TEMMO_STATE_DIR: live + "/.local/state/temmo" }));
  say("own HOME, real XDG state", () => stateDir({ HOME: process.env.PROBE_DIR, XDG_STATE_HOME: live + "/.local/state" }));
  say("history, real HOME", () => history(loadConfig({ HOME: live, TEMMO_URL: "http://127.0.0.1:9" })));
  say("history, real state", () => history(loadConfig({ HOME: process.env.PROBE_DIR, TEMMO_STATE_DIR: live + "/.local/state/temmo" })));
  say("history, env under a wrong key", () => history(loadConfig({ env: { HOME: process.env.PROBE_DIR } })));
  const bus = loadConfig({ HOME: process.env.PROBE_DIR, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude" });
  const failed = await publish(bus, "temmo-demo--status", "x").then(() => "sent", (error) => error.message);
  say("bus", () => [bus.url, failed, asked.length]);
  say("own env", () => stateDir({ HOME: process.env.PROBE_DIR }));
  say("sockets", () => [process.env.TEMMO_RUNNER_SOCKET, process.env.GH_TOKEN ?? "no token", process.env.TEMMO_PARENT ?? "no session"]);
});
`;

/** Runs the probe file under the operator's real HOME and returns what each call gave. */
function probe(t, command) {
  const dir = tempDir(t, "temmo-never-live-");
  const file = path.join(dir, "probe.test.mjs"), out = path.join(dir, "out.jsonl");
  writeFileSync(file, PROBE);
  const { NODE_TEST_CONTEXT: _context, XDG_CONFIG_HOME: _config, XDG_STATE_HOME: _state, XDG_DATA_HOME: _data, TEMMO_STATE_DIR: _dir, TEMMO_URL: _url, ...outer } = process.env;
  const env = { ...outer, HOME: LIVE, TEMMO_PG_PORT: "1", TEMMO_TOKEN: "operator-token", GH_TOKEN: "gh-token", TEMMO_PARENT: "claude#0", PROBE_DIR: dir, PROBE_OUT: out, TEMMO_TEST_START_WAIT_MS: "0", TEMMO_TEST_RERUN: "0" };
  hermeticGit(env, dir);
  const run = spawnSync(process.execPath, [...command, file], { cwd: ROOT, env, encoding: "utf8", timeout: 120_000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return { dir, said: Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map(line => JSON.parse(line))) };
}

const REFUSED = /^refused: A test reached the operator's live folder .*npm test -- <file>/;

function wrongEnvRefused({ dir, said }) {
  for (const name of ["real HOME, own state", "own HOME, real state", "own HOME, real XDG state"]) assert.match(said[name], REFUSED, name);
  for (const name of ["history, real HOME", "history, real state"]) assert.match(said[name], REFUSED, name);
  const [url, failed, sent] = said.bus;
  assert.equal(url, "http://127.0.0.1:8794");
  assert.match(failed, /A test reached the operator's live bus/);
  assert.equal(sent, 0, "no request left");
  assert.equal(said["own env"], path.join(dir, ".local", "state", "temmo"));
}

test("npm test gives a test with no env scratch folders, a dead bus and no operator token, and refuses a partly wrong env", t => {
  const result = probe(t, ["scripts/run-tests.mjs"]);
  const [state, url, token] = result.said["no env"];
  assert.ok(!state.startsWith(LIVE + path.sep), state);
  assert.ok(!result.said.config.startsWith(LIVE + path.sep), result.said.config);
  assert.deepEqual([url, token], ["http://127.0.0.1:9", ""]);
  assert.ok(!result.said["history, env under a wrong key"].includes(LIVE + path.sep));
  const [socket, ...rest] = result.said.sockets;
  assert.match(socket, /no-runner\.sock$/);
  assert.deepEqual(rest, ["no token", "no session"]);
  wrongEnvRefused(result);
});

// oncebitten-ignore test-git-hermetic: a run without the setup is what this tests; probe() sets the test gitconfig itself
for (const [name, command] of [["node --test <file>", ["--test"]], ["node --test --test-isolation=none <file>", ["--test", "--test-isolation=none"]], ["node <file>", []]]) {
  test(`${name}, which loads no setup, is refused the operator's folders`, t => {
    const result = probe(t, command);
    for (const call of ["no env", "config", "history, env under a wrong key"]) assert.match(result.said[call], REFUSED, call);
    wrongEnvRefused(result);
  });
}

test("outside a test the guard changes nothing", t => {
  const dir = tempDir(t, "temmo-never-live-");
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const code = `const { stateDir } = await import(${JSON.stringify(path.join(ROOT, "lib/config.ts"))}); console.log(stateDir({ HOME: ${JSON.stringify(LIVE)}, TEMMO_STATE_DIR: ${JSON.stringify(path.join(LIVE, ".local/state/temmo"))} }));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: dir, env, encoding: "utf8" });
  assert.equal(run.stdout.trim(), path.join(LIVE, ".local/state/temmo"), run.stderr);
});
