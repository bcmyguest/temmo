import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import { setup } from "../lib/setup.ts";
import { busAnswers, checkSandbox, runnerAnswers, runnerUnit, servicePath, summary, uiAnswers, unitWord } from "../lib/setup-services.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const SYSTEMD = { "is-active": "active\n" };

// A machine whose systemctl answers from `systemctl`, by its --user verb, and whose services answer from `answers`.
function machine({ bins = ["systemctl", "claude"], systemctl = SYSTEMD, answers = {}, openshell, env = {}, root = ROOT, turns = [] } = {}) {
  const home = tempDir({ after }, "temmo-setup-services-");
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "systemctl") return { code: 0, stderr: "", stdout: systemctl[args[1]] ?? "" };
    if (cmd === "/bin/openshell") return { code: 0, stdout: '{"sandboxes":[]}', stderr: "", ...openshell };
    return { code: 0, stdout: "", stderr: "" };
  };
  let text = "";
  const m = {
    home, calls, unit: (role) => path.join(home, ".config", "systemd", "user", `temmo-${role}.service`),
    opts: {
      env: { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1", ...env }, home, root, run, turns: async () => turns, out: { write: (s) => { text += s; } },
      which: (bin) => (bins.includes(bin) ? `/bin/${bin}` : ""), answers: { bus: async () => true, runner: async () => true, ui: async () => true, ...answers },
    },
    setup: async (...argv) => { text = ""; calls.length = 0; assert.equal(await setup(["--no-ui", "--agent", "claude", ...argv], m.opts), 0); return text; },
  };
  return m;
}

test("setup writes, enables and starts the runner for this copy and this node, and says running once it answers", async () => {
  let asked = 0;
  const m = machine({ answers: { runner: async () => ++asked > 2 } });
  const text = await m.setup();
  assert.match(text, /^runner: running$/m);
  assert.equal(asked, 3, "asked before the install, then until it answered");
  const unit = readFileSync(m.unit("runner"), "utf8");
  assert.ok(unit.includes(`ExecStart=${process.execPath} ${ROOT}/runner/main.mjs\n`));
  assert.ok(unit.includes(`WorkingDirectory=${ROOT}\n`));
  assert.ok(m.calls.includes("systemctl --user enable --now temmo-runner"));
  assert.match(text, /works now: message bus, session runner$/m);
});

test("a service that systemd starts but that never answers is not called running", async () => {
  const m = machine({ systemctl: { "is-active": "failed\n" }, answers: { runner: async () => false, bus: async () => false } });
  const text = await m.setup();
  assert.doesNotMatch(text, /^(bus|runner): running/m);
  assert.match(text, /^runner: started temmo-runner, but it does not answer: Postgres is not running$/m);
  assert.match(text, /next step: npx -p @temmo\/cli@latest temmo postgres up/);
});

test("an existing runner unit is kept, and one that does not answer gets the restart command", async () => {
  const m = machine();
  mkdirSync(path.dirname(m.unit("runner")), { recursive: true });
  writeFileSync(m.unit("runner"), "# mine\n");
  assert.match(await m.setup(), /^runner: kept .*temmo-runner\.service; running$/m);
  m.opts.answers.runner = async () => false;
  assert.match(await m.setup(), /^runner: kept .*temmo-runner\.service, but it does not answer/m);
  assert.equal(readFileSync(m.unit("runner"), "utf8"), "# mine\n");
  assert.ok(!m.calls.some((c) => /temmo-runner/.test(c) && /enable|restart/.test(c)));
});

test("a runner started by hand is left alone, --no-runner installs none, and without systemd setup prints the command", async () => {
  const hand = machine();
  assert.match(await hand.setup(), /^runner: running, started outside systemd; left alone$/m);
  assert.ok(!existsSync(hand.unit("runner")));
  const down = { answers: { runner: async () => false } };
  const skipped = machine(down);
  assert.match(await skipped.setup("--no-runner"), /^runner: skipped by --no-runner/m);
  assert.ok(!existsSync(skipped.unit("runner")));
  const bare = machine({ ...down, bins: ["claude"] });
  assert.match(await bare.setup(), /^runner: no systemd: run `node .*runner\/main\.mjs` in the background$/m);
  assert.match(await bare.setup(), /not working: session runner/);
});

test("after a new copy, services that run from it restart; the bus and runner wait for running turns", async () => {
  const systemctl = { ...SYSTEMD, show: `{ argv[]=node ${ROOT}/runner/main.mjs }\n` };
  const m = machine({ systemctl, answers: { runner: async () => false } });
  await m.setup();
  m.opts.answers.runner = async () => true;
  m.opts.env.TEMMO_SETUP_COPIED = "1";
  assert.match(await m.setup(), /^runner: kept .*; restarted on the new version; running$/m);
  assert.ok(m.calls.includes("systemctl --user try-restart temmo-bus"));
  m.opts.turns = async () => ["claude#1"];
  assert.match(await m.setup(), /^runner: kept .*; still on the old version while 1 turn\(s\) run: rerun setup when they end; running$/m);
  assert.ok(!m.calls.some((c) => c.includes("try-restart")));
  systemctl.show = "{ argv[]=node /srv/other/runner/main.mjs }\n";
  m.opts.turns = async () => [];
  await m.setup();
  assert.ok(!m.calls.some((c) => c.includes("try-restart")), "a unit that runs another copy is left alone");
});

test("a turn that starts while setup runs still stops the runner restart", async () => {
  const m = machine({ systemctl: { ...SYSTEMD, show: `{ argv[]=node ${ROOT}/runner/main.mjs }\n` }, answers: { runner: async () => false }, env: { TEMMO_SETUP_COPIED: "1" } });
  await m.setup();
  m.opts.turns = async () => (m.calls.includes("claude plugin install temmo@temmo") ? ["claude#1"] : []);
  assert.match(await m.setup(), /^runner: kept .*; still on the old version while 1 turn/m);
  assert.ok(!m.calls.includes("systemctl --user try-restart temmo-runner"));
});

test("a failed copy leaves the installed one in place", async () => {
  const m = machine();
  const cache = path.join(m.home, "_npx", "a", "node_modules", "@temmo", "cli");
  const app = path.join(m.home, ".local", "share", "temmo", "app");
  for (const dir of [cache, app]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(cache, "package.json"), "{}");
  writeFileSync(path.join(app, "old"), "");
  const run = () => ({ code: 1, stdout: "", stderr: "offline" });
  assert.equal(await setup([], { ...m.opts, root: cache, run }), 1);
  assert.ok(existsSync(path.join(app, "old")));
});

const context = (m) => ({ ...m.opts, pgUp: true, upgrade: null });
const UP = { works: true, note: "running" };

test("sandbox check: missing, gateway down, not registered and ready each say so with one command", () => {
  const cases = [
    [{ bins: ["systemctl"] }, /^not set up\. Temmo asks before it runs a session you start on this machine, as you\. OpenShell is not installed$/, /^curl .*install\.sh \| OPENSHELL_VERSION=v[\d.]+ sh$/],
    [{ openshell: { code: 1, stderr: "Error:   × connect error: transport error\n" } }, /^not set up\. Temmo asks before it runs a session you start on this machine, as you\. .*: connect error: transport error$/, /^systemctl --user restart openshell-gateway$/],
    [{ openshell: { code: 1, stderr: "Error:   × No active gateway.\n  │ Set one\n" } }, /No active gateway/, /^openshell gateway add /],
    [{ openshell: { code: 0, stdout: "hello" } }, /printed no JSON/, /openshell/],
  ];
  for (const [options, note, fix] of cases) {
    const part = checkSandbox(context(machine({ bins: ["systemctl", "openshell"], ...options })), UP);
    assert.equal(part.works, false);
    assert.match(part.note, note);
    assert.match(part.fix, fix);
  }
  const down = context(machine({ bins: ["openshell"], openshell: { code: 1, stderr: "No active gateway" } }));
  assert.match(checkSandbox(down, { works: false, note: "", fix: "" }).note, /asks before it runs .* OpenShell is installed/, "without the runner the app does not offer OpenShell");
  const ready = context(machine({ bins: ["openshell"] }));
  assert.deepEqual(checkSandbox(ready, UP), { works: true, note: "ready. Sessions you start in a git repo run in it" });
  assert.equal(checkSandbox(ready, { works: false, note: "", fix: "start it" }).fix, "start it");
});

test("sandbox check: without OpenShell the note follows the startPlace and hostStarts settings", () => {
  const m = machine({ bins: [] });
  const note = (defaults) => {
    mkdirSync(path.join(m.home, ".config", "temmo"), { recursive: true });
    writeFileSync(path.join(m.home, ".config", "temmo", "defaults.json"), JSON.stringify({ url: "http://127.0.0.1:1", tokenFile: "/none", ...defaults }));
    return checkSandbox(context(m), UP).note;
  };
  assert.match(note({}), /Temmo asks before/);
  assert.match(note({ hostStarts: true }), /without asking: "Run without a sandbox" is on\. OpenShell is not installed$/);
  assert.match(note({ startPlace: "folder" }), /Your startPlace setting runs sessions on this machine, as you\./);
});

test("sandbox check: an openshell outside the runner's own PATH is not ready", { skip: process.platform !== "linux" }, (t) => {
  const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { env: { PATH: "/nowhere" }, stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => child.kill());
  const m = machine({ systemctl: { show: `${child.pid}\n` } });
  m.opts.which = (bin, env) => (bin === "systemctl" || (bin === "openshell" && env.PATH.split(":").includes("/bin")) ? `/bin/${bin}` : "");
  const part = checkSandbox(context(m), UP);
  assert.equal(part.works, false);
  assert.match(part.note, /^not set up\. The runner does not find \/bin\/openshell: its PATH lacks \/bin$/);
});

test("the service PATH drops npx, relative and login-session folders and adds the usual ones once", () => {
  const env = { HOME: "/home/x", XDG_RUNTIME_DIR: "/run/user/1", PATH: "/home/x/.npm/_npx/1/node_modules/.bin:/opt/a b/bin:.:/run/user/1/fnm/bin:/usr/bin" };
  assert.equal(servicePath(env, "/opt/node/bin/node"), "/opt/a b/bin:/usr/bin:/opt/node/bin:/home/x/.local/bin:/usr/local/bin:/bin");
  assert.match(runnerUnit("/srv/temmo", env), /^Environment="PATH=\/opt\/a b\/bin:/m);
  assert.equal(unitWord('/a%b/"c'), '"/a%%b/\\"c"');
});

test("the live checks accept only the real service", async (t) => {
  const dir = tempDir(t, "temmo-setup-live-");
  const tokenFile = path.join(dir, "token");
  writeFileSync(tokenFile, "tk_right\n");
  const socket = path.join(dir, "runner.sock");
  const listen = async (handler, where) => {
    const server = http.createServer(handler);
    t.after(() => server.close());
    await new Promise((resolve) => { server.listen(...where, resolve); });
    return `http://127.0.0.1:${server.address().port}`;
  };
  const env = { HOME: dir, TEMMO_RUNNER_SOCKET: socket };
  assert.equal(await runnerAnswers(env), false);
  await listen((req, res) => res.end(req.url === "/v1/health" ? '{"ok":true}' : "{}"), [socket]);
  assert.equal(await runnerAnswers(env), true);
  const bus = await listen((req, res) => { res.statusCode = req.headers.authorization === "Bearer tk_right" ? 200 : 401; res.end(); }, [0, "127.0.0.1"]);
  assert.equal(await busAnswers(bus, tokenFile), true);
  writeFileSync(tokenFile, "tk_wrong\n");
  assert.equal(await busAnswers(bus, tokenFile), false);
  assert.equal(await uiAnswers(await listen((_, res) => res.end('{"build":"a"}'), [0, "127.0.0.1"])), true);
  assert.equal(await uiAnswers(await listen((_, res) => res.end("<html>"), [0, "127.0.0.1"])), false);
});

test("the summary names each part and gives one next step, the first missing part's", () => {
  const text = summary([["message bus", UP], ["web app", { works: false, note: "down", fix: "start it" }], ["sandbox", { works: false, note: "not set up", fix: "install it" }]], "open the page");
  assert.match(text, /works now: message bus\n {2}not working: web app: down\n {2}not working: sandbox: not set up\n {2}next step: start it\n/);
  assert.doesNotMatch(text, /install it/);
  assert.match(summary([["message bus", UP]], "open the page"), /next step: open the page$/);
});
