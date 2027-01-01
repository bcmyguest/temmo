import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { doctor } from "../lib/doctor.ts";
import { runCli } from "../lib/cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const okProbes = { postgres: async () => true, bus: async () => true, runner: async () => true, ui: async () => true };

/** A scratch install: fake HOME, fake package root, fake PATH, scripted probes and run. */
function make({ bins = [], probes = {}, runImpl, env = {}, root } = {}) {
  const home = tempDir({ after }, "temmo-doctor-");
  const pkgRoot = root || tempDir({ after }, "temmo-doctor-root-");
  if (!root) writeFileSync(path.join(pkgRoot, "package.json"), `${JSON.stringify({ name: "@temmo/cli", version: "9.9.9", engines: { node: ">=24" } })}\n`);
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push([cmd, ...args].join(" "));
    return runImpl ? runImpl(cmd, args, opts) : { code: 0, stdout: "", stderr: "" };
  };
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  let text = "";
  const out = { write: (s) => { text += s; } };
  const opts = { env: { HOME: home, PATH: "/bin", ...env }, home, root: pkgRoot, run, which, probes: { ...okProbes, ...probes }, out, timeoutMs: 2000 };
  return { home, pkgRoot, calls, opts, text: () => text };
}

/** Runs doctor to a JSON array (--json) or the printed report (no --json). */
async function report(opts, argv = ["--json"]) {
  let text = "";
  await doctor(argv, { ...opts, out: { write: (s) => { text += s; } } });
  return argv.includes("--json") ? JSON.parse(text) : text;
}

const line = (lines, part) => lines.find((l) => l.part === part);

test("node: ok against engines.node, fail when the running node is below it", async () => {
  const good = make();
  assert.equal(line(await report(good.opts), "node").status, "ok");
  const root = tempDir({ after }, "temmo-doctor-old-");
  writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ name: "@temmo/cli", engines: { node: ">=999" } })}\n`);
  const old = make({ root });
  const bad = line(await report(old.opts), "node");
  assert.equal(bad.status, "fail");
  assert.match(bad.found, />=999/);
});

test("config: defaults.json found is ok, absent warns, broken JSON fails", async () => {
  const missing = make();
  assert.equal(line(await report(missing.opts), "config").status, "warn");
  const file = path.join(missing.home, ".config", "temmo", "defaults.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '{"url":"http://127.0.0.1:8794"}\n');
  assert.equal(line(await report(missing.opts), "config").status, "ok");
  writeFileSync(file, "{ not json");
  assert.equal(line(await report(missing.opts), "config").status, "fail");
});

test("projects: recorded projects are ok, none warns with the fix", async () => {
  const none = make();
  const warn = line(await report(none.opts), "projects");
  assert.equal(warn.status, "warn");
  assert.equal(warn.fix, "start an agent in a git repo; the repo then joins by itself");
  mkdirSync(path.join(none.home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(none.home, ".config", "temmo", "projects.json"),
    JSON.stringify([{ project: "demo", root: "/tmp/demo" }]) + "\n");
  const ok = line(await report(none.opts), "projects");
  assert.equal(ok.status, "ok");
  assert.match(ok.found, /demo/);
});

test("version: a dev checkout passes, a published copy without the app warns", async () => {
  const dev = make();
  assert.equal(line(await report(dev.opts), "version").status, "ok");
  const root = tempDir({ after }, "temmo-doctor-pub-");
  writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ name: "@temmo/cli", version: "9.9.9" })}\n`);
  writeFileSync(path.join(root, "npm-lock.json"), "{}\n");
  const pub = make({ root });
  const warn = line(await report(pub.opts), "version");
  assert.equal(warn.status, "warn");
  assert.match(warn.found, /9\.9\.9 is not set up yet/);
  assert.equal(warn.fix, "temmo setup");
});
test("bus, runner and ui: an answering probe is ok, a silent one fails with its restart fix", async () => {
  const up = make();
  for (const part of ["bus", "runner", "ui"]) assert.equal(line(await report(up.opts), part).status, "ok");
  const down = make({ probes: { bus: async () => false, runner: async () => false, ui: async () => false } });
  const bus = line(await report(down.opts), "bus");
  assert.equal(bus.status, "fail");
  assert.equal(bus.fix, "temmo setup", "with no unit installed there is nothing to restart");
  const units = path.join(down.home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(path.join(units, "ai-collab-bus.service"), "[Unit]\n");
  assert.equal(line(await report(down.opts), "bus").fix, "systemctl --user restart ai-collab-bus", "the fix names the installed unit");
  assert.equal(line(await report(down.opts), "runner").status, "fail");
  assert.equal(line(await report(down.opts), "ui").status, "fail");
});

test("services: an active unit is ok; answering without a unit says started by hand; an inactive unit fails", async () => {
  const byHand = make();
  const hand = line(await report(byHand.opts), "temmo-bus");
  assert.equal(hand.status, "ok");
  assert.match(hand.found, /started by hand/);

  const units = path.join(byHand.home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  const unit = path.join(units, "temmo-bus.service");
  writeFileSync(unit, "[Unit]\n");
  const beside = line(await report(byHand.opts), "temmo-bus");
  assert.equal(beside.status, "warn", "an installed unit that is not the one answering");
  assert.match(beside.found, /started by hand/);
  byHand.opts.probes.bus = async () => false;
  const inactive = line(await report(byHand.opts), "temmo-bus");
  assert.equal(inactive.status, "fail");
  assert.match(inactive.fix, /systemctl --user restart temmo-bus/);

  const active = make({ runImpl: (cmd, args) => (args.includes("is-active") ? { code: 0, stdout: "active\n", stderr: "" } : { code: 0, stdout: "", stderr: "" }) });
  mkdirSync(path.join(active.home, ".config", "systemd", "user"), { recursive: true });
  writeFileSync(path.join(active.home, ".config", "systemd", "user", "temmo-bus.service"), "[Unit]\n");
  assert.equal(line(await report(active.opts), "temmo-bus").status, "ok");
});

test("sandbox: without OpenShell it warns and carries the install command, never fails", async () => {
  const warn = line(await report(make().opts), "sandbox");
  assert.equal(warn.status, "warn");
  assert.match(warn.found, /OpenShell is not installed/);
  assert.match(warn.fix, /openshell/);
});

test("git and gh: git missing fails; gh missing or signed out only warns", async () => {
  const noGit = make({ bins: [] });
  assert.equal(line(await report(noGit.opts), "git").status, "fail");
  const noGh = line(await report(make({ bins: ["git"] }).opts), "gh");
  assert.equal(noGh.status, "warn");
  assert.equal(line(await report(make({ bins: ["git", "gh"] }).opts), "git").status, "ok");

  const signedIn = make({ bins: ["git", "gh"], runImpl: () => ({ code: 0, stdout: "Logged in", stderr: "" }) });
  assert.equal(line(await report(signedIn.opts), "gh").status, "ok");
  const signedOut = make({ bins: ["git", "gh"], runImpl: () => ({ code: 1, stdout: "", stderr: "not logged in" }) });
  const warn = line(await report(signedOut.opts), "gh");
  assert.equal(warn.status, "warn");
  assert.equal(warn.fix, "gh auth login");
});

test("agents: a CLI on PATH is ok; none found only warns", async () => {
  assert.equal(line(await report(make({ bins: ["claude"] }).opts), "agents").status, "ok");
  const warn = line(await report(make().opts), "agents");
  assert.equal(warn.status, "warn");
  assert.match(warn.found, /no agent CLI/);
});

test("a hanging check becomes a fail line at the deadline and the report still prints", async () => {
  const hang = make({ probes: { bus: () => new Promise(() => {}) } });
  const start = Date.now();
  const code = await doctor(["--json"], { ...hang.opts, timeoutMs: 300 });
  assert.equal(code, 1);
  const bus = line(JSON.parse(hang.text()), "bus");
  assert.equal(bus.status, "fail");
  assert.match(bus.found, /bus did not answer within 0.3s/);
  assert.ok(Date.now() - start < 10_000, "the report finished instead of hanging");
  assert.ok(line(JSON.parse(hang.text()), "runner"), "the other checks still ran");
});

test("a check that throws becomes a fail line, never a crash", async () => {
  const boom = make({ probes: { runner: () => { throw new Error("boom"); } } });
  const code = await doctor(["--json"], boom.opts);
  assert.equal(code, 1);
  const runner = line(JSON.parse(boom.text()), "runner");
  assert.equal(runner.status, "fail");
  assert.match(runner.found, /boom/);
});

test("exit code: 0 when nothing fails, 1 when any part fails; --json prints the lines as JSON", async () => {
  const fine = make({ bins: ["git", "gh", "claude"], runImpl: () => ({ code: 0, stdout: "active\n", stderr: "" }) });
  assert.equal(await doctor(["--json"], fine.opts), 0);
  const broken = make({ probes: { bus: async () => false } });
  assert.equal(await doctor(["--json"], broken.opts), 1);
});

test("the text report prints one padded line per part with the fix in brackets", async () => {
  const h = make();
  const text = await report(h.opts, []);
  const rows = text.trim().split("\n");
  assert.equal(rows.length, 15);
  assert.match(rows[0], /^node\s+ok {4}v\d+/);
  const sandbox = rows.find((r) => r.startsWith("sandbox"));
  assert.match(sandbox, /warn {2}.*\[fix: .+\]/);
});

test("temmo doctor runs without TEMMO_PROJECT and TEMMO_PEER, and --json reaches doctor", async () => {
  const home = tempDir({ after }, "temmo-doctor-cli-");
  let text = "";
  const code = await runCli(["doctor", "--json"], { env: { HOME: home, PATH: "/bin" }, stdout: { write: (s) => { text += s; } } });
  assert.ok(code === 0 || code === 1, `doctor exits 0 or 1, got ${code}`);
  assert.doesNotMatch(text, /disabled/);
  const lines = JSON.parse(text);
  assert.ok(lines.some((l) => l.part === "node" && l.status === "ok"));
});

test("a command that blocks does not make an answering service look down, and every command has a time limit", async () => {
  // The probe gives up after 300 ms of wall clock, as the real ones do after 3 s; each command blocks the process for 200 ms.
  const slow = () => new Promise((resolve) => { const start = Date.now(); setTimeout(() => resolve(Date.now() - start < 300), 20); });
  const limits = [];
  // The sandbox check runs its commands as soon as the runner answers, while the bus and the UI are still being asked.
  const h = make({ bins: ["git", "gh", "openshell", "systemctl"], probes: { bus: slow, ui: slow }, runImpl: (_cmd, _args, opts) => {
    limits.push(opts?.timeout);
    spawnSync(process.execPath, ["-e", "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)"]);
    return { code: 0, stdout: "active\n", stderr: "" };
  } });
  const lines = await report(h.opts);
  for (const part of ["bus", "ui"]) assert.equal(line(lines, part).status, "ok", part);
  assert.ok(limits.length >= 4 && limits.every((ms) => ms > 0), `each command is limited: ${limits}`);
});

test("gh that never answers is not called signed out, and a mistyped flag is refused", async () => {
  const hung = make({ bins: ["gh"], runImpl: () => ({ code: 1, stdout: "", stderr: "spawnSync gh ETIMEDOUT" }) });
  assert.match(line(await report(hung.opts), "gh").found, /no answer/);
  const typo = make();
  assert.equal(await doctor(["--jsno"], typo.opts), 1);
  assert.match(typo.text(), /unknown argument --jsno/);
  assert.deepEqual(typo.calls, [], "nothing ran");
});

test("postgres down is its own failing line, before the services that need it", async () => {
  const lines = await report(make({ probes: { postgres: async () => false, bus: async () => false } }).opts);
  assert.equal(line(lines, "postgres").status, "fail");
  assert.match(line(lines, "postgres").fix, /postgres up/);
  assert.ok(lines.findIndex((l) => l.part === "postgres") < lines.findIndex((l) => l.part === "bus"));
  assert.equal(line(await report(make().opts), "postgres").status, "ok");
});
