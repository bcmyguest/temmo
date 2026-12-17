// Auto-deploy checks the restart and rolls back: a failed bus, runner or UI check points the deploy link at the last
// good commit, restarts once, and leaves the failed sha alone until main moves. Fakes stand in for git, npm, systemd and the probes.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLink } from "../lib/deploy-tree.ts";
import { deploy } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const T0 = Date.parse("2026-12-17T12:00:00.000Z");
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const NODE = "/usr/bin/node";

// A host checkout last shipped at OLD; origin/main moves to NEW. verify is the UI check's exit status.
function world(t, { verify = 0 } = {}) {
  const root = realpathSync(tempDir(t, "deploy-rollback-"));
  const dir = join(root, "host");
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(join(dir, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  const env = {
    TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    TEMMO_RUNNER_SOCKET: join(root, "no.sock"),
  };
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  writeFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({
    at: new Date(T0 - 3600_000).toISOString(), status: "deployed", line: "deployed", deployed: OLD, ref: "main", tree: dir, sha: OLD,
  }));
  const rollbackTree = join(env.XDG_CACHE_HOME, "temmo-deploy", "main-rollback");
  const w = { dir, env, rollbackTree, calls: [], head: OLD, published: [], clock: T0 };
  w.run = async (file, argv, options = {}) => {
    w.calls.push({ file, argv, cwd: options.cwd });
    if (file === "git") {
      if (argv[0] === "symbolic-ref") return ok("main\n");
      if (argv[0] === "pull") w.head = NEW;
      if (argv[0] === "rev-parse") return ok(`${argv[1] === "HEAD" ? w.head : NEW}\n`);
      if (argv[0] === "status") return ok("");
      return ok();
    }
    if (file === NODE) return { status: verify, stdout: "", stderr: "" };
    return ok();
  };
  w.last = () => JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), "utf8"));
  w.io = (extra = {}) => ({
    env, run: w.run, hostCheckout: dir, npm: ["npm"], nodePath: NODE,
    out: { write: () => {} }, err: { write: () => {} },
    publish: async (line) => { w.published.push(line); },
    inflight: async () => [], drain: { hold: async () => true, release: async () => {} },
    now: () => w.clock, wait: async (ms) => { w.clock += ms; },
    ...extra,
  });
  w.restarts = () => w.calls.filter((c) => c.file === "systemctl").map((c) => c.argv.join(" "));
  w.count = (file) => w.calls.filter((c) => c.file === file).length;
  return w;
}

for (const service of ["bus", "runner"]) {
  test(`a failed ${service} health check after the restart rolls back to the last good commit`, async (t) => {
    const w = world(t);
    assert.equal(await deploy(["--if-moved"], w.io()), 0);
    assert.equal(readLink(w.env), w.dir, "the new build is pointed at first");
    w.published.length = 0;
    const unit = w.calls.find((c) => c.file === "systemd-run");
    assert.ok(unit, "the restart runs as a transient unit");
    assert.ok(unit.argv.includes("--settle"), "the unit checks the restart after it runs");
    assert.equal(w.last().previousDeployed, OLD);

    const probe = async (name) => (name === service ? `${service} did not answer its health check` : null);
    assert.equal(await deploy(["--settle"], w.io({ probe })), 1);
    assert.equal(readLink(w.env), w.rollbackTree, "the link goes back to the last good commit");
    assert.ok(w.calls.some((c) => c.file === "npm" && c.cwd === w.rollbackTree && c.argv.includes("build")), "the good commit is built");
    assert.match(w.restarts().at(-1), /temmo-ui\.service/, "the UI restarts once more on the good commit");
    assert.match(w.restarts().at(-1), /temmo-bus/);
    assert.match(w.restarts().at(-1), /temmo-runner/);
    assert.equal(w.published.length, 1);
    assert.match(w.published[0], new RegExp(`${service} did not answer its health check`));
    assert.match(w.published[0], new RegExp(`rolled back to ${OLD.slice(0, 12)}`));
    assert.equal(w.last().status, "failed");
    assert.equal(w.last().rejected, NEW);
    assert.equal(w.last().deployed, OLD);

    // The failed sha waits: the next tick finds main where the rollback left it, and deploys nothing.
    const npmBefore = w.count("npm");
    const systemdBefore = w.count("systemd-run");
    assert.equal(await deploy(["--if-moved"], w.io()), 0);
    assert.equal(w.count("npm"), npmBefore, "the failed sha is not built again");
    assert.equal(w.count("systemd-run"), systemdBefore, "the failed sha is not restarted again");
    assert.equal(w.last().rejected, NEW);
  });
}

test("a failed UI check rolls back before the bus and runner restart", async (t) => {
  const w = world(t, { verify: 1 });
  assert.equal(await deploy(["--if-moved"], w.io()), 1);
  assert.equal(readLink(w.env), w.rollbackTree);
  assert.equal(w.count("systemd-run"), 0, "bus and runner are not restarted onto a UI that failed");
  assert.equal(w.restarts().length, 2, "the UI restarts for the new build and once more for the rollback");
  assert.ok(w.restarts().every((r) => /temmo-ui\.service/.test(r)));
  assert.match(w.published[0], /UI verify exited 1/);
  assert.match(w.published[0], /rolled back/);
  assert.equal(w.last().status, "failed");
  assert.equal(w.last().rejected, NEW);
});

test("a healthy restart is left alone", async (t) => {
  const w = world(t);
  assert.equal(await deploy(["--if-moved"], w.io()), 0);
  w.published.length = 0;
  const npmBefore = w.count("npm");
  assert.equal(await deploy(["--settle"], w.io({ probe: async () => null })), 0);
  assert.equal(readLink(w.env), w.dir);
  assert.equal(w.count("npm"), npmBefore, "nothing is built on a healthy restart");
  assert.deepEqual(w.published, [], "a healthy restart publishes nothing");
  assert.equal(w.last().status, "deployed");
  assert.equal(w.last().deployed, NEW);
});
