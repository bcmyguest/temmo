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
const LATER = "3".repeat(40);
const T0 = Date.parse("2026-12-17T12:00:00.000Z");
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const NODE = "/usr/bin/node";
const short = (sha) => sha.slice(0, 12);

// A host checkout last shipped at OLD; origin/main is at main (NEW by default). verify is the UI check's exit status.
// rollbackBuildFails makes the build of the last good commit fail; noDeployed drops the record of the last shipped main.
function world(t, { verify = 0, rollbackBuildFails = false, noDeployed = false } = {}) {
  const root = realpathSync(tempDir(t, "deploy-rollback-"));
  const dir = join(root, "host");
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(join(dir, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  const env = {
    TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
    TEMMO_RUNNER_SOCKET: join(root, "no.sock"),
  };
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  const record = { at: new Date(T0 - 3600_000).toISOString(), status: "deployed", line: "deployed", ref: "main", tree: dir, sha: OLD };
  if (!noDeployed) record.deployed = OLD;
  writeFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify(record));
  const rollbackTree = join(env.XDG_CACHE_HOME, "temmo-deploy", "main-rollback");
  const w = { dir, env, rollbackTree, calls: [], head: OLD, main: NEW, published: [], clock: T0 };
  w.run = async (file, argv, options = {}) => {
    w.calls.push({ file, argv, cwd: options.cwd });
    if (file === "git") {
      if (argv[0] === "symbolic-ref") return ok("main\n");
      if (argv[0] === "pull") w.head = w.main;
      if (argv[0] === "rev-parse") return ok(`${argv[1] === "HEAD" ? w.head : w.main}\n`);
      if (argv[0] === "status") return ok("");
      return ok();
    }
    if (file === "npm" && rollbackBuildFails && argv.includes("build") && String(options.cwd).endsWith("main-rollback")) {
      return { status: 1, stdout: "", stderr: "" };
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
    const unit = w.calls.find((c) => c.file === "systemd-run");
    assert.ok(unit, "the restart runs as a transient unit");
    assert.ok(unit.argv.includes("--settle"), "the unit checks the restart after it runs");
    assert.equal(w.last().previousDeployed, OLD);
    w.published.length = 0;

    const probe = async (name) => (name === service ? `${service} did not answer its health check` : null);
    assert.equal(await deploy(["--settle"], w.io({ probe })), 1);
    assert.equal(readLink(w.env), w.rollbackTree, "the link goes back to the last good commit");
    assert.ok(w.calls.some((c) => c.file === "npm" && c.cwd === w.rollbackTree && c.argv.includes("build")), "the good commit is built");
    assert.match(w.restarts().at(-1), /temmo-ui\.service/, "the UI restarts once more on the good commit");
    assert.match(w.restarts().at(-1), /temmo-bus/);
    assert.match(w.restarts().at(-1), /temmo-runner/);
    assert.equal(w.published.length, 1);
    assert.match(w.published[0], new RegExp(`${service} did not answer its health check at ${short(NEW)}; rolled back to ${short(OLD)}`));
    assert.equal(w.last().status, "failed");
    assert.equal(w.last().rejected, NEW);
    assert.equal(w.last().deployed, OLD);
    assert.equal(w.last().previousDeployed, OLD);

    // The failed sha waits: the next tick finds main where the rollback left it, and deploys nothing.
    const npmBefore = w.count("npm");
    const systemdBefore = w.count("systemd-run");
    assert.equal(await deploy(["--if-moved"], w.io()), 0);
    assert.equal(w.count("npm"), npmBefore, "the failed sha is not built again");
    assert.equal(w.count("systemd-run"), systemdBefore, "the failed sha is not restarted again");
    assert.equal(w.last().rejected, NEW);
  });
}

test("a later move of main deploys and clears the rejected sha", async (t) => {
  const w = world(t);
  assert.equal(await deploy(["--if-moved"], w.io()), 0);
  const probe = async (name) => (name === "bus" ? "bus did not answer its health check" : null);
  assert.equal(await deploy(["--settle"], w.io({ probe })), 1);
  assert.equal(w.last().rejected, NEW);

  w.main = LATER;
  const npmBefore = w.count("npm");
  assert.equal(await deploy(["--if-moved"], w.io()), 0);
  assert.ok(w.count("npm") > npmBefore, "the new main is built");
  assert.equal(readLink(w.env), w.dir, "the link returns to the host checkout");
  assert.equal(w.last().status, "deployed");
  assert.equal(w.last().deployed, LATER);
  assert.equal(w.last().rejected, undefined, "the rejected sha is cleared once main moves on");
});

test("a failed UI check rolls back before the bus and runner restart", async (t) => {
  const w = world(t, { verify: 1 });
  assert.equal(await deploy(["--if-moved"], w.io()), 1);
  assert.equal(readLink(w.env), w.rollbackTree);
  assert.equal(w.count("systemd-run"), 0, "bus and runner are not restarted onto a UI that failed");
  assert.equal(w.restarts().length, 2, "the UI restarts for the new build and once more for the rollback");
  assert.ok(w.restarts().every((r) => /temmo-ui\.service/.test(r)));
  assert.match(w.published[0], new RegExp(`UI verify exited 1 at ${short(NEW)}; rolled back to ${short(OLD)}`));
  assert.equal(w.last().status, "failed");
  assert.equal(w.last().rejected, NEW);
});

test("when the rollback build fails the operator line says so and the link stays on the new build", async (t) => {
  const w = world(t, { verify: 1, rollbackBuildFails: true });
  assert.equal(await deploy(["--if-moved"], w.io()), 1);
  assert.equal(readLink(w.env), w.dir, "the link is not moved to a rollback that did not build");
  assert.match(w.published[0], new RegExp(`UI verify exited 1 at ${short(NEW)}; rollback to ${short(OLD)} failed: UI build exited 1`));
  assert.equal(w.last().deployed, OLD);
  assert.equal(w.last().rejected, NEW);
});

test("with no earlier main on record the operator line still names the failed sha", async (t) => {
  const w = world(t, { verify: 1, noDeployed: true });
  assert.equal(await deploy(["--if-moved"], w.io()), 1);
  assert.equal(readLink(w.env), w.dir);
  assert.match(w.published[0], new RegExp(`UI verify exited 1 at ${short(NEW)}; no earlier main to roll back to`));
  assert.equal(w.last().rejected, NEW);
});

test("a settle rollback that fails keeps the new build as deployed and the earlier main as previousDeployed", async (t) => {
  const w = world(t, { rollbackBuildFails: true });
  assert.equal(await deploy(["--if-moved"], w.io()), 0);
  w.published.length = 0;
  const probe = async (name) => (name === "runner" ? "runner did not answer its health check" : null);
  assert.equal(await deploy(["--settle"], w.io({ probe })), 1);
  assert.equal(readLink(w.env), w.dir, "the link stays on the new build when no rollback built");
  assert.equal(w.last().deployed, NEW);
  assert.equal(w.last().previousDeployed, OLD);
  assert.equal(w.last().rejected, NEW);
  assert.match(w.published[0], new RegExp(`runner did not answer its health check at ${short(NEW)}; rollback to ${short(OLD)} failed`));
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
