// What setup and the refusals say about the sandbox: missing, gateway down, ready, and a run without a terminal.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { OPENSHELL_INSTALL, OPENSHELL_MISSING } from "../lib/openshell-install.ts";
import { noSandboxRefusal } from "../lib/sessions/launch.ts";
import { setup } from "../lib/setup.ts";
import { scaled } from "./helpers/time.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const DOWN = { code: 1, stdout: "", stderr: "Error:   × connect error: transport error\n" };
const READY = { code: 0, stdout: '{"sandboxes":[]}', stderr: "" };

// Setup's output and the commands it ran on a machine whose openshell gives this answer; none installed without one.
async function report(t, openshell) {
  const home = tempDir(t, "temmo-setup-offer-");
  const ran = [];
  let text = "";
  const code = await setup(["--agent", "claude"], {
    env: { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1" }, home, root: ROOT, turns: async () => [], out: { write: (s) => { text += s; } },
    which: (bin) => (["systemctl", "claude", ...(openshell ? ["openshell"] : [])].includes(bin) ? `/bin/${bin}` : ""),
    run: (cmd, args) => {
      ran.push([cmd, ...args].join(" "));
      if (cmd === "/bin/openshell") return openshell;
      return { code: 0, stderr: "", stdout: args[1] === "is-active" ? "active\n" : "" };
    },
    answers: { bus: async () => true, runner: async () => true, ui: async () => true },
  });
  assert.equal(code, 0);
  return { text, ran };
}

test("OpenShell missing: the recommendation and its command come before the phone steps, and setup runs no installer", async (t) => {
  const { text, ran } = await report(t);
  const block = text.slice(text.indexOf("\nSandbox (recommended)"), text.indexOf("\nPhone access"));
  assert.ok(block.split("\n").some((line) => line.trim() === OPENSHELL_INSTALL), block);
  assert.match(block, /Docker or Podman and asks for your admin password\. Then run setup again to finish\./);
  assert.match(block, /builders and agents started by agents do not run, and a session you start runs as you, with your full access\./);
  assert.match(block, /Agents you start in a terminal run as you either way\./);
  assert.ok(!ran.some((command) => /curl|install\.sh/.test(command)), ran.join("\n"));
});

test("gateway down: setup says so with the command that starts it, and does not offer the install", async (t) => {
  const { text } = await report(t, DOWN);
  assert.match(text, /^sandbox: .*OpenShell is installed, but its gateway does not answer: connect error: transport error\n {2}To start it, run: systemctl --user restart openshell-gateway$/m);
  assert.ok(!text.includes(OPENSHELL_INSTALL));
});

test("ready: one line, and no recommendation", async (t) => {
  const { text } = await report(t, READY);
  assert.deepEqual(text.split("\n").filter((line) => /sandbox/i.test(line) && !line.startsWith("  works now")), ["sandbox: ready. Sessions you start in a git repo run in it"]);
});

test("without a terminal, and with stdin held open, setup prints the recommendation and exits 0", async (t) => {
  const home = tempDir(t, "temmo-setup-pipe-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  const fake = (name, body) => { writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  fake("systemctl", 'case "$2" in is-active) echo active;; esac');
  const server = http.createServer((_, res) => res.end('{"ok":true}'));
  t.after(() => server.close());
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const socket = path.join(home, "runner.sock");
  const runner = http.createServer((_, res) => res.end('{"ok":true}'));
  t.after(() => runner.close());
  await new Promise((resolve) => { runner.listen(socket, resolve); });
  const args = [path.join(ROOT, "scripts", "temmo.mjs"), "setup", "--no-ui", "--port", String(server.address().port)];
  const child = spawn(process.execPath, args, { cwd: home, stdio: ["pipe", "pipe", "pipe"], env: { HOME: home, PATH: bin, TEMMO_PG_PORT: "1", TEMMO_RUNNER_SOCKET: socket } });
  t.after(() => child.kill());
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { text += chunk; });
  const timer = setTimeout(() => child.kill(), scaled(30_000));
  const code = await new Promise((resolve) => { child.on("close", resolve); });
  clearTimeout(timer);
  assert.equal(code, 0, text);
  // A packaged openshell in /usr/bin is on every service's PATH, so on such a machine setup reports on that one.
  assert.match(text, /^(Sandbox \(recommended\): not installed yet$|sandbox: )/m);
});

test("a refused start leads with the install command only when OpenShell is missing", () => {
  const missing = noSandboxRefusal(OPENSHELL_MISSING);
  assert.ok(missing.indexOf(OPENSHELL_INSTALL) > 0 && missing.indexOf(OPENSHELL_INSTALL) < missing.indexOf("Run without a sandbox"), missing);
  assert.ok(!noSandboxRefusal("the sandbox needs a git repository, and this project is not one").includes(OPENSHELL_INSTALL));
});

test("README and quick start give the command setup prints", () => {
  for (const file of ["README.md", "docs/quick-start.md"]) {
    assert.ok(readFileSync(path.join(ROOT, file), "utf8").split("\n").some((line) => line.trim() === OPENSHELL_INSTALL), file);
  }
});
