// A picked base stays with its place: an OpenShell start with one goes to the runner's sandbox, never to the host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { envPayload, triggerLabel } from "../web/lib/branch-picker.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { FAKE_OPENSHELL } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "http://127.0.0.1:8801";
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

// A project whose branch older sits one commit behind main.
function repo(home) {
  const root = path.join(home, "demo");
  const git = (...args) => execFileSync("git", ["-C", root, ...ID, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git("commit", "--quiet", "--allow-empty", "-m", "one");
  git("branch", "older");
  git("commit", "--quiet", "--allow-empty", "-m", "two");
  return { root, git };
}

async function world(t, { shared = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-openshell-base-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of ["claude", "opencode", "openshell"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const { root, git } = repo(home);
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "opencode,claude", XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x", TEMMO_RUNNER_SOCKET: socket, ...(shared ? { TEMMO_OPENSHELL_SANDBOX: "dev-box" } : {}),
  };
  const starts = [];
  const runner = () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "opencode#52ac1bb835c92ab4" } }; } });
  const ui = createUi({ cfg: loadConfig(env), env, runner, runnerStarts: true, models: async () => ({ opencode: [], claude: [] }) });
  t.after(() => ui.close());
  const post = async (body) => {
    const response = await ui.handle(new Request(`${ORIGIN}/api/start`, {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", harness: "opencode", prompt: "go", ...body }),
    }), "start");
    return { status: response.status, body: await response.json() };
  };
  return { post, starts, git };
}

for (const shared of [false, true]) for (const harness of ["opencode", "claude"]) {
  test(`a ${harness} OpenShell start with a base goes to the runner's sandbox${shared ? ", also past a shared sandbox" : ""}`, async (t) => {
    const { post, starts, git } = await world(t, { shared });
    const made = await post({ harness, place: "openshell", base: "older", branch: "feat/picked" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(starts.length, 1);
    assert.equal(starts[0].place, "openshell");
    assert.equal(starts[0].base, "older");
    assert.equal(starts[0].branch, "feat/picked");
    assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1, "the web server made no host worktree");
  });
}

test("an OpenShell start refuses what the sandbox cannot honour, and starts nothing on the host instead", async (t) => {
  const { post, starts } = await world(t, { shared: true });
  for (const body of [{ base: "no-such-branch" }, { base: "--all" }, { worktreePath: "/tmp" }, { base: "older", harness: "claude", startMode: "plan" }]) {
    const refused = await post({ place: "openshell", ...body });
    assert.equal(refused.status, 400, JSON.stringify([body, refused.body]));
  }
  assert.equal((await post({ place: "folder", base: "older" })).status, 400, "the shared folder never changes branch");
  assert.deepEqual(starts, []);
});

test("the start body keeps OpenShell for every pick", () => {
  const picks = [["older", ""], ["older", "feat/x"], ["", "feat/x"], ["", ""]];
  for (const [base, branch] of picks) {
    assert.deepEqual(envPayload("openshell", { base, branch, worktreePath: "/w" }), { place: "openshell", ...(base ? { base } : {}), ...(branch ? { branch } : {}) });
  }
  assert.equal(triggerLabel("openshell", { base: "older", branch: "", worktreePath: "" }, "main"), "from older");
  assert.equal(triggerLabel("openshell", { base: "", branch: "", worktreePath: "" }, "main"), "from main");
});

test("the runner opens the sandbox session on a worktree at the picked base", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-openshell-base-run-");
  const { root, git } = repo(home);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL,
    TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "opencode,operator,runner", TEMMO_TIMEOUT_MS: "2000",
  };
  const adapter = createFakeAdapter({ harness: "opencode" });
  adapter.capabilities = { ...adapter.capabilities, places: ["folder", "worktree", "openshell"] };
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  const made = await runner.start({ project: "demo", harness: "opencode", prompt: "go", system: false, place: "openshell", base: "older" });
  assert.equal(made.status, "started", JSON.stringify(made));
  const { options } = adapter.calls.find((call) => call.op === "open");
  assert.equal(options.place, "openshell");
  assert.ok(options.cwd.startsWith(path.join(root, ".claude", "worktrees") + path.sep), options.cwd);
  assert.equal(execFileSync("git", ["-C", options.cwd, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), git("rev-parse", "older"));
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "main", "the shared folder stays on its branch");
});
