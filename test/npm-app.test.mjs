// The published npm package installs its app with exactly the dependencies package-lock.json holds (lib/npm-app.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NPM_LOCK, installApp } from "../lib/npm-app.ts";
import { packPluginCopy } from "../lib/plugin-copy.ts";
import { setup } from "../lib/setup.ts";
import { shipLock } from "../tools/build-package.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const read = (...file) => JSON.parse(fs.readFileSync(path.join(...file), "utf8"));

// A home and a published package in it, as `npm install -g` leaves one.
function published(t) {
  const home = tempDir(t, "temmo-npm-app-");
  const root = path.join(home, "global", "temmo");
  fs.mkdirSync(root, { recursive: true });
  shipLock(repo, root);
  return { home, root, app: path.join(home, ".local", "share", "temmo", "app") };
}

// npm ci, as far as setup sees it.
function npmCi(calls, code = 0) {
  return (cmd, args, { cwd } = {}) => {
    calls.push([cmd === process.execPath ? "node" : cmd, ...args].join(" "));
    if (cmd !== "npm") return { code: 0, stdout: "", stderr: "" };
    fs.mkdirSync(path.join(cwd, "node_modules"), { recursive: true });
    if (code === 0) fs.writeFileSync(path.join(cwd, "node_modules", ".package-lock.json"), "{}");
    return { code, stdout: "", stderr: code ? "npm error network" : "" };
  };
}

const quiet = { write() {} };

test("the published package names no dependencies and ships the lock", (t) => {
  const { root } = published(t);
  const pkg = read(root, "package.json");
  assert.equal(pkg.dependencies, undefined);
  assert.ok(pkg.files.includes(NPM_LOCK));
  assert.deepEqual(read(root, NPM_LOCK), read(repo, "package-lock.json"));
});

test("setup from the published package runs npm ci on the lock in the app folder and reruns from there", async (t) => {
  const { home, root, app } = published(t);
  const calls = [];
  const opts = { env: { HOME: home, PATH: "/bin" }, home, root, out: quiet, run: npmCi(calls), which: () => "" };
  const rerun = `node ${path.join(app, "scripts", "temmo.mjs")} setup --agent cursor`;
  assert.equal(await setup(["--agent", "cursor"], opts), 0);
  assert.deepEqual(calls, ["npm ci --omit=dev --no-audit --no-fund", rerun]);
  assert.deepEqual(read(app, "package.json").dependencies, read(repo, "package.json").dependencies);
  assert.deepEqual(read(app, "package-lock.json"), read(repo, "package-lock.json"));

  calls.length = 0;
  assert.equal(await setup(["--agent", "cursor"], opts), 0);
  assert.deepEqual(calls, [rerun], "the same version is not installed twice");
});

test("a failed npm ci leaves the installed app, and the next setup installs", async (t) => {
  const { home, root, app } = published(t);
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, "package.json"), '{"version":"0.0.1"}');
  const opts = { env: { HOME: home, PATH: "/bin" }, home, root, out: quiet, which: () => "" };
  assert.equal(await setup([], { ...opts, run: npmCi([], 1) }), 1);
  assert.equal(read(app, "package.json").version, "0.0.1");
  assert.equal(await setup([], { ...opts, run: npmCi([]) }), 0);
  assert.equal(read(app, "package.json").version, read(repo, "package.json").version);
});

test("an install that died during the swap keeps the old app when npm fails again", (t) => {
  const { root, app } = published(t);
  fs.mkdirSync(`${app}.old`, { recursive: true });
  fs.writeFileSync(path.join(`${app}.old`, "package.json"), '{"version":"0.0.1"}');
  assert.match(installApp(root, app, npmCi([], 1)), /^npm ci failed: npm error network/);
  assert.equal(read(app, "package.json").version, "0.0.1");
});

test("setup points services an older global install wrote at the app", async (t) => {
  const { home, root, app } = published(t);
  const units = path.join(home, ".config", "systemd", "user");
  fs.mkdirSync(units, { recursive: true });
  const unit = (dir) => `[Service]\nWorkingDirectory=${dir}\nEnvironment=MINE=1\nExecStart=node ${dir}/runner/main.mjs\n`;
  fs.writeFileSync(path.join(units, "temmo-runner.service"), unit(root));
  fs.writeFileSync(path.join(units, "temmo-bus.service"), unit("/srv/checkout"));
  const calls = [];
  assert.equal(await setup([], { env: { HOME: home, PATH: "/bin" }, home, root, out: quiet, run: npmCi(calls), which: () => "" }), 0);
  assert.equal(fs.readFileSync(path.join(units, "temmo-runner.service"), "utf8"), unit(app));
  assert.equal(fs.readFileSync(path.join(units, "temmo-bus.service"), "utf8"), unit("/srv/checkout"));
  assert.ok(calls.includes("systemctl --user daemon-reload"));
});

test("the global temmo runs the installed app's CLI once there is one", (t) => {
  const { home, root, app } = published(t);
  packPluginCopy(repo, root);
  shipLock(repo, root);
  const temmo = (...args) => spawnSync(process.execPath, [path.join(root, "scripts", "temmo.mjs"), ...args], { env: { HOME: home, PATH: process.env.PATH }, encoding: "utf8" });
  const { version } = read(repo, "package.json");
  const help = temmo("help");
  assert.match(help.stdout, /^usage: temmo/);
  assert.equal(help.stderr, "");
  assert.ok(temmo("task", "help").stderr.includes(`is not set up yet: run npx @temmo/cli@${version} setup`));

  fs.mkdirSync(path.join(app, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(app, "scripts", "temmo.mjs"), 'console.log("app", ...process.argv.slice(2));');
  fs.writeFileSync(path.join(app, "package.json"), '{"version":"0.0.1"}');
  const old = temmo("task", "list");
  assert.equal(old.stdout, "app task list\n");
  assert.equal(old.stderr, `temmo: running 0.0.1; run npx @temmo/cli@${version} setup to switch to ${version}\n`);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ version }));
  assert.equal(temmo("task", "list").stderr, "");
});
