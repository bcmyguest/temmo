// VM sandboxes (docs/vm-sandbox.md): the setting picks the driver for the whole process, every call goes to the VM gateway,
// and what cannot run in a VM is refused, never run in a container or on the host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySandboxDriver, openshellCommand, VM_LAUNCHER, vmSandboxes } from "../lib/sandbox-driver.ts";
import { ensureSandbox } from "../lib/sandbox.ts";
import { flushSandbox } from "../lib/sandbox-vm.ts";
import { createGateway, GATEWAY_UNIT, vmGatewayDown } from "../lib/sandbox-gateway.ts";
import { gatewayDefaultImage } from "../lib/sandbox-image.ts";
import { checkSandbox } from "../lib/setup-services.ts";
import { placeCommand } from "../lib/sessions/control.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { vmEnv } from "./helpers/vm-openshell.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const NAMES = fileURLToPath(new URL("../lib/names.ts", import.meta.url));
const launch = (env, ...args) => spawnSync(VM_LAUNCHER, args, { env, encoding: "utf8" });

function defaults(t, text) {
  const file = path.join(tempDir(t, "temmo-driver-"), "defaults.json");
  if (text !== undefined) writeFileSync(file, text);
  return file;
}

test("Docker stays the default: no file, no key and \"docker\" leave the openshell command alone", (t) => {
  for (const text of [undefined, "{}", '{"sandboxDriver":"docker"}', "{broken"]) {
    const env = { TEMMO_OPENSHELL_BIN: "/opt/openshell" };
    applySandboxDriver(env, defaults(t, text));
    assert.deepEqual(env, { TEMMO_OPENSHELL_BIN: "/opt/openshell" }, text);
  }
  assert.equal(openshellCommand({}), "openshell");
});

test("sandboxDriver \"vm\" replaces the openshell command, and going back to Docker drops an inherited one", (t) => {
  const env = { TEMMO_OPENSHELL_BIN: "/opt/openshell" };
  applySandboxDriver(env, defaults(t, '{"sandboxDriver":"vm"}'));
  assert.equal(vmSandboxes(env), true);
  assert.equal(openshellCommand(env), VM_LAUNCHER);
  applySandboxDriver(env, defaults(t, "{}"));
  assert.deepEqual(env, {});
});

test("a misspelled driver, or a VM setting in broken JSON, is refused by name and reaches no gateway", (t) => {
  for (const [text, named] of [['{"sandboxDriver":"mvm"}', "mvm"], ['{"sandboxDriver":"vm",', "unreadable"]]) {
    const vm = vmEnv(tempDir(t, "temmo-driver-"));
    applySandboxDriver(vm.env, defaults(t, text));
    const out = launch(vm.env, "sandbox", "exec", "-n", "a", "--", "true");
    assert.equal(out.status, 1);
    assert.match(out.stderr, new RegExp(`sandboxDriver in defaults.json is "${named}"; use "docker" or "vm"`));
    assert.deepEqual(vm.lines(), []);
  }
});

test("every process that loads names.ts takes the setting from its own config folder", (t) => {
  const home = tempDir(t, "temmo-driver-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), '{"sandboxDriver":"vm"}');
  const read = `import(${JSON.stringify(NAMES)}).then(() => console.log(process.env.TEMMO_OPENSHELL_BIN))`;
  const out = execFileSync(process.execPath, ["-e", read], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });
  assert.equal(out.trim(), VM_LAUNCHER);
});

test("the launcher reaches only the VM gateway, with its own config folder, whatever gateway the env names", (t) => {
  accessSync(VM_LAUNCHER, constants.X_OK);
  const { env, lines } = vmEnv(tempDir(t, "temmo-driver-"));
  const out = launch({ ...env, OPENSHELL_GATEWAY: "openshell", OPENSHELL_GATEWAY_ENDPOINT: "https://127.0.0.1:17670" }, "sandbox", "delete", "a b");
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(lines(), [`temmo-vm|${env.XDG_CONFIG_HOME}/openshell-vm||sandbox delete a b`]);
});

test("without /dev/kvm a create fails with the reason and never reaches a gateway", async (t) => {
  const { env, kvm, lines } = vmEnv(tempDir(t, "temmo-driver-"));
  rmSync(kvm);
  await assert.rejects(ensureSandbox({ openshell: VM_LAUNCHER, env, name: "a" }), /kvm is missing, so this machine cannot run a VM/);
  assert.equal(launch(env, "sandbox", "create", "--name", "a").status, 1);
  assert.deepEqual(lines(), []);
});

test("a gateway named temmo-vm that runs containers gets no create", (t) => {
  const { env, calls } = vmEnv(tempDir(t, "temmo-driver-"), { driver: "openshell-driver-docker" });
  const out = launch(env, "sandbox", "create", "--name", "a");
  assert.equal(out.status, 1);
  assert.match(out.stderr, /the gateway temmo-vm does not use the VM driver/);
  assert.deepEqual(calls(), ["gateway info"]);
});

test("each way the VM gateway is missing has its own reason and command, never the Docker gateway's", async (t) => {
  const { env, kvm } = vmEnv(tempDir(t, "temmo-driver-"));
  const check = () => createGateway({ env, bin: VM_LAUNCHER, graceMs: 0 }).check();
  assert.equal(await check(), null);
  rmSync(kvm);
  const noKvm = await check();
  assert.match(noKvm.reason, /VM sandboxes are on, but .*kvm is missing/);
  const unregistered = vmGatewayDown("Error:   × Unknown gateway 'temmo-vm'.", false);
  assert.match(unregistered.command, /gateway add https:\/\/127\.0\.0\.1:17671 --local --name temmo-vm$/);
  const silent = vmGatewayDown("Error:   × connect error: transport error", true);
  assert.match(silent.command, /^systemctl --user restart temmo-vm-gateway; journalctl/);
  for (const { command, lead } of [noKvm, unregistered, silent]) assert.ok(!`${lead} ${command}`.includes(GATEWAY_UNIT) && !command.includes("17670"));
});

test("setup checks the VM gateway in VM mode", (t) => {
  const { env } = vmEnv(tempDir(t, "temmo-driver-"));
  const asked = [];
  const run = (cmd, args) => { asked.push([cmd, ...args].join(" ")); return cmd === VM_LAUNCHER ? { code: 1, stdout: "", stderr: "Error:   × connect error" } : { code: 0, stdout: "", stderr: "" }; };
  const part = checkSandbox({ env, root: env.HOME, pgUp: true, upgrade: null, run, which: (bin) => `/bin/${bin}` }, { works: false, note: "", fix: "" });
  assert.equal(part.works, false);
  assert.match(part.note, /VM sandboxes are on, but their gateway does not answer/);
  assert.ok(asked.includes("systemctl --user cat temmo-vm-gateway"), asked.join("\n"));
});

test("a repo image builds on the VM gateway's default image", (t) => {
  const { env } = vmEnv(tempDir(t, "temmo-driver-"));
  for (const [dir, driver] of [["openshell", "docker"], ["openshell-vm", "vm"]]) {
    mkdirSync(path.join(env.XDG_CONFIG_HOME, dir), { recursive: true });
    writeFileSync(path.join(env.XDG_CONFIG_HOME, dir, "gateway.toml"), `[openshell.drivers.${driver}]\ndefault_image = "base-${driver}"\n`);
  }
  assert.equal(gatewayDefaultImage(env), "base-vm");
  assert.equal(gatewayDefaultImage({ ...env, TEMMO_OPENSHELL_BIN: "openshell" }), "base-docker");
});

test("a shared-sandbox wake uses this process's openshell command", (t) => {
  const before = process.env.TEMMO_OPENSHELL_BIN;
  t.after(() => { if (before === undefined) delete process.env.TEMMO_OPENSHELL_BIN; else process.env.TEMMO_OPENSHELL_BIN = before; });
  process.env.TEMMO_OPENSHELL_BIN = VM_LAUNCHER;
  assert.equal(placeCommand(["claude", []], "/w", { kind: "openshell", sandbox: "a" })[0], VM_LAUNCHER);
});

test("a sandbox still owned by a killed gateway is started again once the ownership ends", async (t) => {
  const home = tempDir(t, "temmo-driver-");
  const tried = path.join(home, "tried");
  const { env, calls } = vmEnv(home, { script: `case "$*" in
  "sandbox list"*) echo '{"sandboxes":[{"name":"a","phase":"Error"}]}'; exit 0;;
  "sandbox start a") [ -f '${tried}' ] || { touch '${tried}'; printf 'Error:   × message: "sandbox is owned by gateway\\n  │ replica f190 which advertises no peer endpoint"\\n' >&2; exit 1; };;
esac` });
  assert.equal(await ensureSandbox({ openshell: VM_LAUNCHER, env, name: "a" }), "a");
  assert.deepEqual(calls().slice(1), ["sandbox exec --no-tty -n a -- sync", "sandbox stop a", "sandbox start a", "sandbox stop a", "sandbox start a", "sandbox exec --no-tty -n a -- true"]);
});

test("a VM listed as Ready while it is gone is not handed out until a command runs in it", async (t) => {
  const home = tempDir(t, "temmo-driver-");
  const gone = path.join(home, "gone");
  writeFileSync(gone, "");
  const { env, calls } = vmEnv(home, { script: `case "$*" in
  "sandbox list"*) echo '{"sandboxes":[{"name":"a","phase":"Ready"}]}'; exit 0;;
  *" -- true") [ ! -f '${gone}' ] || { rm '${gone}'; echo "Error:   × sandbox 'a' is not ready (phase: Provisioning)" >&2; exit 1; };;
esac` });
  assert.equal(await ensureSandbox({ openshell: VM_LAUNCHER, env, name: "a" }), "a");
  assert.equal(calls().filter((call) => call.endsWith(" -- true")).length, 2);
});

test("a flush runs sync in a VM, says why it failed, and does nothing for a container", async (t) => {
  const { env, calls } = vmEnv(tempDir(t, "temmo-driver-"), { script: 'case "$*" in *" bad -- sync") echo "Error:   × not ready" >&2; exit 1;; esac' });
  assert.equal(await flushSandbox({ openshell: VM_LAUNCHER, env, name: "a" }), "");
  assert.match(await flushSandbox({ openshell: VM_LAUNCHER, env, name: "bad" }), /not ready/);
  assert.equal(await flushSandbox({ openshell: "/no/such/openshell", env: { PATH: env.PATH }, name: "a" }), "");
  assert.deepEqual(calls(), ["sandbox exec --no-tty -n a -- sync", "sandbox exec --no-tty -n bad -- sync"]);
});

test("the runner flushes the session's VM when each turn ends", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-driver-");
  const vm = vmEnv(home);
  const root = path.join(home, "demo");
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  execFileSync("git", ["-C", root, "commit", "--quiet", "--allow-empty", "-m", "init"]);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = { ...vm.env, TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_URL: fake.url, TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "claude,operator,runner", TEMMO_TIMEOUT_MS: "2000" };
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"] } });
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["claude", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  const flushes = () => vm.calls().filter((call) => call.endsWith(" -- sync")).length;
  const until = async (count) => {
    const end = Date.now() + 20_000;
    while (flushes() < count) {
      if (Date.now() > end) throw new Error(`timed out waiting for flush ${count}: ${vm.calls().join("; ")}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "one", place: "openshell", system: false });
  await until(1);
  await runner.send(session, { text: "two" });
  await until(2);
});
