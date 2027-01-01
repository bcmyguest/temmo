// `temmo setup` as the one command: prerequisites, Postgres, the OpenShell question and phone access on a terminal.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { OPENSHELL_INSTALL } from "../lib/openshell-install.ts";
import { postgresCommand } from "../lib/postgres.ts";
import { missingPrerequisites, nodeTooOld } from "../lib/setup-prereqs.ts";
import { installSandbox, phoneAccess, startPostgres } from "../lib/setup-steps.ts";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const HOST = "box.tail1.ts.net";
const ORIGIN = `https://${HOST}`;
const INSTALL = `sh -c ${OPENSHELL_INSTALL}`;

// A machine with a person at the terminal: each answer is typed once its question is on screen.
function terminal(t, { bins = ["systemctl", "claude", "docker"], typed = {}, installer = { code: 0, installs: true }, tailscale = "Running", serve = { code: 0 } } = {}) {
  const home = tempDir(t, "temmo-setup-one-");
  const has = new Set(bins);
  const calls = [];
  const stdin = new PassThrough();
  stdin.isTTY = true;
  let text = "";
  const web = {};
  const out = { isTTY: true, write: (s) => {
    text += s;
    for (const [question, answer] of Object.entries(typed)) if (s.includes(question)) setImmediate(() => stdin.write(`${answer}\n`));
  } };
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const run = (cmd, args) => {
    const call = [cmd, ...args].join(" ");
    calls.push(call);
    if (cmd === "systemctl") return ok(args[1] === "is-active" ? "active\n" : "");
    if (call === INSTALL) { if (installer.installs) has.add("openshell"); return { ...ok(), code: installer.code }; }
    if (cmd === "/bin/openshell") return ok('{"sandboxes":[]}');
    if (cmd === "/bin/tailscale") {
      if (args[0] === "status") return ok(JSON.stringify({ BackendState: tailscale, Self: { DNSName: `${HOST}.` } }));
      if (args[1] === "status") return ok(JSON.stringify({ Web: web }));
      if (serve.code === 0) web[`${HOST}:443`] = { Handlers: { "/": { Proxy: args.at(-1) } } };
      return { stdout: "", stderr: "", ...serve };
    }
    return ok();
  };
  const which = (bin) => (has.has(bin) ? `/bin/${bin}` : "");
  const env = { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1" };
  return {
    home, calls, env, run, which, out, stdin, text: () => text,
    setup: async (...argv) => {
      text = ""; calls.length = 0;
      const answers = { bus: async () => true, runner: async () => true, ui: async () => true };
      const code = await setup(["--agent", "claude", ...argv], { env, home, root: ROOT, turns: async () => [], out, stdin, run, which, answers });
      return { code, text };
    },
  };
}

test("yes to both questions: the installer runs once, the sandbox is ready, and the phone gets the address and a QR code", async (t) => {
  const m = terminal(t, { bins: ["systemctl", "claude", "docker", "tailscale"], typed: { "Install OpenShell now?": "y", "Serve the UI to your tailnet?": "yes" } });
  const first = await m.setup();
  assert.equal(first.code, 0);
  assert.ok(first.text.indexOf(OPENSHELL_INSTALL) < first.text.indexOf("Install OpenShell now?"), "the exact command is shown before the question");
  assert.match(first.text, /asks for your admin password/);
  assert.equal(m.calls.filter((c) => c === INSTALL).length, 1);
  assert.match(first.text, /sandbox: ready\./);
  assert.ok(m.calls.indexOf("systemctl --user restart temmo-ui") > m.calls.findIndex((c) => c.includes("serve --bg")), "the app restarts after it is served");
  assert.match(first.text, /phone: on, at https:\/\/box\.tail1\.ts\.net\n\n.*\u2588/);
  assert.match(first.text, /works now: message bus, session runner, web app, sandbox, phone access\n {2}next step: .*scan the code or open https:\/\/box\.tail1\.ts\.net$/m);
  const token = readFileSync(path.join(m.home, ".config", "temmo", "bus-token"), "utf8").trim();
  assert.ok(!first.text.includes(token));

  const again = await m.setup();
  assert.doesNotMatch(again.text, /\[y\/N\]/, "a rerun asks nothing");
  assert.ok(!m.calls.some((c) => c === INSTALL || c.includes("serve --bg") || c.includes("restart")), m.calls.join("\n"));
  assert.match(again.text, /phone: on, at https:\/\/box/);
});

test("no to both: nothing is installed or served, and setup says what is not sandboxed", async (t) => {
  const m = terminal(t, { bins: ["systemctl", "claude", "docker", "tailscale"], typed: { "Install OpenShell now?": "n", "Serve the UI to your tailnet?": "" } });
  const { code, text } = await m.setup();
  assert.equal(code, 0);
  assert.ok(!m.calls.some((c) => c === INSTALL || c.includes("serve --bg")), m.calls.join("\n"));
  const after = text.slice(text.indexOf("sandbox: not installed"));
  assert.match(after, /a session you start runs as you, with your full access/);
  assert.ok(after.includes(OPENSHELL_INSTALL));
  assert.match(text, /not working: phone access: not turned on\n {2}next step: .*open http:\/\/127\.0\.0\.1:8795 on this machine/);
});

test("an installer that fails, or installs nothing, leaves setup finishing without the sandbox", async (t) => {
  for (const [installer, why] of [[{ code: 1 }, /sandbox: the installer failed \(exit 1\)/], [{ code: 0 }, /sandbox: the installer ended, but openshell is not installed/]]) {
    const m = terminal(t, { typed: { "Install OpenShell now?": "y" }, installer });
    const { code, text } = await m.setup("--no-ui");
    assert.equal(code, 0);
    assert.match(text, why);
    assert.match(text, /not working: sandbox: /);
  }
});

test("end of input answers every question no", async (t) => {
  const m = terminal(t, { bins: ["systemctl", "claude", "docker", "tailscale"] });
  m.stdin.end();
  m.stdin.resume();
  const { code } = await m.setup();
  assert.equal(code, 0);
  assert.ok(!m.calls.some((c) => c === INSTALL || c.includes("serve --bg")));
});

test("without a terminal on both ends setup asks nothing", async (t) => {
  const m = terminal(t, { bins: ["systemctl", "claude", "docker", "tailscale"] });
  m.out.isTTY = false;
  const { text } = await m.setup();
  assert.doesNotMatch(text, /\[y\/N\]/);
  assert.match(text, /Sandbox \(recommended\): not installed yet/);
  assert.ok(!m.calls.some((c) => c === INSTALL || c.includes("serve --bg")));
});

test("without Docker or Podman the OpenShell installer is not offered", async (t) => {
  const m = terminal(t, { bins: ["systemctl", "claude"] });
  const say = [];
  const missing = { works: false, note: "not set up", fix: OPENSHELL_INSTALL };
  const part = await installSandbox({ ctx: { env: m.env, root: ROOT, run: m.run, which: m.which, pgUp: true, upgrade: null }, runner: { works: true, note: "" }, missing, out: m.out, stdin: m.stdin, say: (line) => say.push(line) });
  assert.equal(part, missing);
  assert.doesNotMatch(m.text(), /\[y\/N\]/);
});

test("phone access names one next step for each thing Tailscale lacks, and a refused serve is not called on", async (t) => {
  const access = async (options, uiWorks = true) => {
    const m = terminal(t, { typed: { "Serve the UI to your tailnet?": "y" }, ...options });
    const { part, next } = await phoneAccess({ env: m.env, uiUrl: "http://127.0.0.1:8795", uiWorks, uiAnswers: async () => true, run: m.run, which: m.which, out: m.out, stdin: m.stdin, say: () => {} });
    assert.equal(part.works, false);
    return next;
  };
  assert.match(await access({ bins: [] }), /^install Tailscale /);
  assert.match(await access({ bins: ["tailscale"], tailscale: "NeedsLogin" }), /^sign in with: tailscale up/);
  assert.match(await access({ bins: ["tailscale"], serve: { code: 1 } }), /rerun setup to turn on phone access/);
  assert.match(await access({ bins: ["tailscale"] }, false), /once the web app runs/);
});

test("prerequisites are listed together, and a Docker that refuses this user is one of them", () => {
  const none = missingPrerequisites({ env: {}, which: () => "", node: "20.1.0" });
  assert.equal(none.length, 3);
  assert.match(none.join("\n"), /^Node 24 or newer \(this is 20\.1\.0\).*\nDocker, .*\nan agent CLI/);
  assert.deepEqual(missingPrerequisites({ env: {}, which: (bin) => bin, run: () => ({ code: 0, stdout: "", stderr: "" }) }), []);
  const denied = missingPrerequisites({ env: {}, which: (bin) => bin, run: () => ({ code: 1, stdout: "", stderr: "permission denied\nmore\n" }) });
  assert.deepEqual(denied, ["Docker is installed, but does not work for you: permission denied"]);
  assert.ok(nodeTooOld("22.9.0") && !nodeTooOld("24.0.0") && !nodeTooOld("26.1.0"));
});

test("Postgres: one the environment names is never started, and without Docker the fix is to install it", async (t) => {
  const m = terminal(t);
  const say = () => {};
  assert.deepEqual(await startPostgres({ env: m.env, run: m.run, which: m.which, say }), { up: false });
  assert.deepEqual(m.calls, []);
  const server = net.createServer((socket) => socket.destroy());
  t.after(() => server.close());
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  assert.deepEqual(await startPostgres({ env: { ...m.env, TEMMO_PG_PORT: String(server.address().port) }, run: m.run, which: m.which, say }), { up: true });
});

test("postgres up creates the data folder itself, so Docker does not create it and its parents as root", (t) => {
  const home = tempDir(t, "temmo-pg-data-");
  const data = path.join(home, ".local", "state", "temmo", "postgres");
  let existed = false;
  postgresCommand(["up"], { env: { HOME: home }, run: () => { existed = existsSync(data); return { code: 0, stdout: "", stderr: "" }; } });
  assert.ok(existed);
});

test("an old phone origin that nothing serves asks again", async (t) => {
  const m = terminal(t, { bins: ["tailscale"], typed: { "Serve the UI to your tailnet?": "n" } });
  mkdirSync(path.join(m.home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(m.home, ".config", "temmo", "defaults.json"), JSON.stringify({ uiOrigin: ORIGIN }));
  await phoneAccess({ env: m.env, uiUrl: "http://127.0.0.1:8795", uiWorks: true, uiAnswers: async () => true, run: m.run, which: m.which, out: m.out, stdin: m.stdin, say: () => {} });
  assert.match(m.text(), /\[y\/N\]/);
});
