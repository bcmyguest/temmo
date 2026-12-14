// A deploy whose checks fail returns to the last good tree: the link points back, the services restart once,
// the operator hears the failing sha and reason, and that sha waits for main to move (docs/phone-ui.md#rollback).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { DROP_IN, deployCache, deployLink, pointLink } from "../lib/deploy-tree.ts";
import { configDir } from "../lib/config.ts";
import { deploy } from "../lib/land-cli.ts";
import { restartServices } from "../lib/land.ts";
import { tempDir } from "./helpers/tmp.mjs";

const VERIFY = new URL("../deploy/verify-services.mjs", import.meta.url).pathname;
const OLD = "1".repeat(40);
const BRANCH = "5".repeat(40);
const GOOD = "4".repeat(40);
const NEW = "2".repeat(40);
const NEXT = "3".repeat(40);
const T0 = Date.parse("2026-12-05T15:06:00.000Z");
const NODE = "/usr/bin/node";
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const short = (sha) => sha.slice(0, 12);

// A host checkout that last shipped OLD and serves through the deploy link.
function fixture(t) {
  const root = realpathSync(tempDir(t, "deploy-rollback-"));
  const host = join(root, "host");
  mkdirSync(join(host, "lib"), { recursive: true });
  writeFileSync(join(host, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  const env = {
    HOME: root, TEMMO_STATE_DIR: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"),
    XDG_CONFIG_HOME: join(root, "config"), TEMMO_RUNNER_SOCKET: join(root, "no-runner.sock"),
  };
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  pointLink(env, host);
  writeFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({
    at: new Date(T0 - 3600_000).toISOString(), status: "deployed", line: `deployed ${short(OLD)}`, by: "deploy",
    deployed: OLD, ref: "main", tree: host, sha: OLD,
  }));
  return {
    host, env, lastDir: join(deployCache(env), "last-good"),
    last: () => JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), "utf8")),
  };
}

// A fake service manager. systemd-run and systemctl only record; a service answers its health check from the tree the link
// points at, so a broken service is broken on the new host tree and healthy again once the link points back.
function machine(h, { broken = [], uiBroken = false } = {}) {
  const m = { head: OLD, origin: NEW, broken: new Set(broken), uiBroken, events: [] };
  m.linked = () => readlinkSync(deployLink(h.env));
  m.run = async (file, argv, options = {}) => {
    if (file === "git") {
      const [cmd, ...rest] = argv;
      const treeRef = options.cwd !== h.host && options.cwd !== h.lastDir;
      if (cmd === "symbolic-ref") return ok(treeRef ? "feat/path\n" : "main\n");
      if (cmd === "status" || cmd === "fetch") return ok();
      if (cmd === "pull") { m.head = m.origin; m.events.push("pull"); return ok(); }
      if (cmd === "rev-parse" && rest[0] === "--show-toplevel") return ok(`${options.cwd}\n`);
      if (cmd === "rev-parse" && treeRef) return ok(`${BRANCH}\n`);
      if (cmd === "rev-parse") return ok(`${rest[0] === "HEAD" ? m.head : m.origin}\n`);
      m.events.push(`git ${argv.join(" ")}`);
      return ok();
    }
    if (file === "npm") {
      m.events.push(`npm ${argv.join(" ")} in ${options.cwd === h.host ? "host" : options.cwd === h.lastDir ? "last-good" : "tree"}`);
      return ok();
    }
    if (file === "systemctl") { m.events.push("ui restart"); return ok(); }
    if (file === "systemd-run") {
      const services = argv.slice(argv.indexOf("restart") + 1).map((s) => s.replace("temmo-", ""));
      m.events.push(`restart ${services.join("+")}`);
      return ok();
    }
    if (file === NODE && argv[0].endsWith("verify-ui.mjs")) {
      m.events.push("verify ui");
      return m.uiBroken && m.linked() !== h.lastDir ? { status: 1, stdout: "", stderr: "UI unhealthy\n" } : ok();
    }
    if (file === NODE && argv[0].endsWith("verify-services.mjs")) {
      m.events.push("verify services");
      const down = m.linked() === h.host ? [...m.broken] : [];
      return down.length
        ? { status: 1, stdout: `unhealthy: ${down.map((s) => `${s} (no answer)`).join(", ")}\n`, stderr: "" }
        : ok("healthy: bus, runner\n");
    }
    return ok();
  };
  return m;
}

async function runDeploy(h, m, args) {
  let out = "";
  let err = "";
  const published = [];
  const status = await deploy(args, {
    env: h.env, run: m.run, hostCheckout: h.host, npm: ["npm"], nodePath: NODE,
    out: { write: (s) => { out += s; } }, err: { write: (s) => { err += s; } },
    publish: async (line) => { published.push(line); },
    inflight: async () => [],
    drain: { hold: async () => true, release: async () => {} },
    now: () => T0, wait: async () => {},
  });
  return { status, out, err, published };
}

// The events a rollback to the last good worktree records, after the new host tree has been built and pointed at.
const rollbackEvents = (h) => [
  `git worktree add --detach ${h.lastDir} ${OLD}`,
  "npm ci --include=dev in last-good", "npm run build in last-good",
  "ui restart", "restart bus+runner",
];

for (const service of ["bus", "runner"]) {
  test(`a ${service} that fails its check after a deploy returns the link to the last good tree and restarts once`, async (t) => {
    const h = fixture(t);
    const m = machine(h, { broken: [service] });
    const r = await runDeploy(h, m, ["--if-moved"]);
    assert.equal(r.status, 1);
    assert.equal(m.linked(), h.lastDir);
    assert.deepEqual(m.events, [
      "pull", "npm ci --include=dev in host", "npm run build in host",
      "ui restart", "verify ui", "restart bus+runner", "verify services",
      ...rollbackEvents(h),
    ]);
    assert.deepEqual(r.published, [
      `deployed ${short(OLD)}..${short(NEW)}`,
      `failed: unhealthy: ${service} (no answer) at ${short(NEW)}; rolled back to ${short(OLD)}`,
    ]);
    assert.match(r.err, new RegExp(`failed: unhealthy: ${service} .* at ${short(NEW)}`));
    assert.deepEqual(
      { status: h.last().status, failedSha: h.last().failedSha, deployed: h.last().deployed, tree: h.last().tree, ref: h.last().ref },
      { status: "failed", failedSha: NEW, deployed: OLD, tree: h.lastDir, ref: "main" },
    );
  });
}

test("a UI that fails its check returns the link to the last good tree before the bus and runner restart", async (t) => {
  const h = fixture(t);
  const m = machine(h, { uiBroken: true });
  const r = await runDeploy(h, m, ["--if-moved"]);
  assert.equal(r.status, 1);
  assert.equal(m.linked(), h.lastDir);
  // The bus and runner restart once, on the rolled-back tree, and nothing restarts them on the failed one first.
  assert.deepEqual(m.events, [
    "pull", "npm ci --include=dev in host", "npm run build in host",
    "ui restart", "verify ui",
    ...rollbackEvents(h),
  ]);
  assert.deepEqual(r.published, [`failed: UI verify exited 1 at ${short(NEW)}; rolled back to ${short(OLD)}`]);
  assert.equal(h.last().failedSha, NEW);
});

test("a failed sha is not redeployed by auto or plain deploy until main moves", async (t) => {
  const h = fixture(t);
  const m = machine(h, { broken: ["bus"] });
  assert.equal((await runDeploy(h, m, ["--if-moved"])).status, 1);
  const before = m.events.length;

  const tick = await runDeploy(h, m, ["--if-moved"]);
  assert.equal(tick.status, 0);
  assert.equal(tick.out, `unchanged: main at ${short(NEW)} failed its checks; it deploys once main moves\n`);
  assert.deepEqual(tick.published, []);

  const plain = await runDeploy(h, m, []);
  assert.equal(plain.status, 0);
  assert.match(plain.out, new RegExp(`^skipped: main at ${short(NEW)} failed its checks`));
  assert.deepEqual(m.events.slice(before), ["pull"], "a plain deploy pulls, then stops before any build");

  // Main moves and the bus is healthy again: the next tick ships the new commit and points the link back at the host.
  m.origin = NEXT;
  m.broken = new Set();
  const moved = await runDeploy(h, m, ["--if-moved"]);
  assert.equal(moved.status, 0);
  assert.equal(m.linked(), h.host);
  assert.equal(h.last().status, "deployed");
  assert.equal(h.last().deployed, NEXT);
  assert.equal(h.last().failedSha, undefined);
});

test("restart can wait for the restart job, so a check afterwards sees the new processes", async () => {
  const calls = [];
  const run = async (file, argv) => { calls.push([file, argv]); return ok(); };
  await restartServices({ run, stamp: 7, services: ["temmo-bus", "temmo-runner"], wait: true });
  assert.deepEqual(calls, [["systemd-run", ["--user", "--collect", "--wait", "--unit=temmo-restart-7", "systemctl", "--user", "restart", "temmo-bus", "temmo-runner"]]]);
});

test("verify-services answers healthy once the bus replies and the runner answers its health route", async (t) => {
  const root = realpathSync(tempDir(t, "verify-services-"));
  const bus = createServer((req, res) => { res.writeHead(404); res.end(); });
  const runner = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/health") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true })); return; }
    res.writeHead(404); res.end();
  });
  const busUrl = await new Promise((resolve) => bus.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${bus.address().port}`)));
  const socket = join(root, "runner.sock");
  await new Promise((resolve) => runner.listen(socket, resolve));
  t.after(() => { bus.close(); runner.close(); });
  const script = new URL("../deploy/verify-services.mjs", import.meta.url).pathname;
  // Async: the servers above live in this process, so a blocking child would never get their answers.
  const { stdout } = await promisify(execFile)(process.execPath, [script], {
    env: { ...process.env, TEMMO_URL: busUrl, TEMMO_RUNNER_SOCKET: socket }, encoding: "utf8",
  });
  assert.equal(stdout, "healthy: bus, runner\n");
});

test("verify-services takes the bus URL from defaults.json when TEMMO_URL is unset", async (t) => {
  const root = realpathSync(tempDir(t, "verify-defaults-"));
  const bus = createServer((req, res) => { res.writeHead(404); res.end(); });
  const busUrl = await new Promise((resolve) => bus.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${bus.address().port}`)));
  const runner = createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true })); });
  const socket = join(root, "runner.sock");
  await new Promise((resolve) => runner.listen(socket, resolve));
  t.after(() => { bus.close(); runner.close(); });
  const XDG_CONFIG_HOME = join(root, "config");
  const dir = configDir({ XDG_CONFIG_HOME, HOME: root });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "defaults.json"), JSON.stringify({ url: busUrl }));
  const env = { ...process.env, XDG_CONFIG_HOME, HOME: root, TEMMO_RUNNER_SOCKET: socket };
  delete env.TEMMO_URL;
  const { stdout } = await promisify(execFile)(process.execPath, [VERIFY], { env, encoding: "utf8" });
  assert.equal(stdout, "healthy: bus, runner\n");
});

test("a failed --from redeploy of the tree the link already serves rolls back to a rebuild of its last good sha", async (t) => {
  const h = fixture(t);
  const tree = join(h.host, "..", "wt");
  mkdirSync(join(tree, "lib"), { recursive: true });
  writeFileSync(join(tree, "package.json"), JSON.stringify({ name: "@temmo/cli" }));
  writeFileSync(join(tree, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  for (const service of ["temmo-bus", "temmo-ui", "temmo-runner"]) {
    const dropIn = join(h.env.XDG_CONFIG_HOME, "systemd", "user", `${service}.service.d`);
    mkdirSync(dropIn, { recursive: true });
    writeFileSync(join(dropIn, DROP_IN), "[Service]\n");
  }
  pointLink(h.env, tree);
  writeFileSync(join(h.env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({
    at: new Date(T0 - 3600_000).toISOString(), status: "deployed", line: "deployed feat/path", by: "deploy",
    deployed: OLD, ref: "feat/path", tree, sha: GOOD,
  }));
  const m = machine(h, { uiBroken: true });
  const r = await runDeploy(h, m, ["--from", tree]);
  assert.equal(r.status, 1, r.out + r.err);
  assert.equal(m.linked(), h.lastDir, "the link must not stay on the tree that just failed");
  assert.deepEqual(m.events, [
    "npm ci --include=dev in tree", "npm run build in tree",
    "ui restart", "verify ui",
    `git worktree add --detach ${h.lastDir} ${GOOD}`,
    "npm ci --include=dev in last-good", "npm run build in last-good",
    "ui restart", "restart bus+runner",
  ]);
  assert.deepEqual(r.published, [`failed: UI verify exited 1 at ${short(BRANCH)}; rolled back to ${short(GOOD)}`]);
});
