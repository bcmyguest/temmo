// npm test runs without the operator's temmo config: the global setup points XDG_CONFIG_HOME at an empty dir, so a
// machine's ~/.config/temmo/sandbox-hosts.json does not add a "personal" rule to the sandbox policies the tests pin
// (PR #328: the recorded verify failed on the host in test/pi-openshell.test.mjs for this reason).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";
import { hermeticConfig } from "./helpers/global-setup.mjs";
import { pgPasswordFile } from "../lib/postgres.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("a test under the suite's global setup reads no sandbox hosts from the operator's config", (t) => {
  const home = tempDir(t, "temmo-op-home-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "sandbox-hosts.json"), JSON.stringify(["personal.example:443"]));
  const probeDir = tempDir(t, "temmo-probe-");
  const probe = path.join(probeDir, "probe.test.mjs");
  writeFileSync(probe, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    `import { readSandboxHosts } from ${JSON.stringify(path.join(ROOT, "lib", "sandbox-hosts.ts"))};`,
    'test("probe", () => assert.deepEqual(readSandboxHosts(), []));',
  ].join("\n"));
  const env = { ...process.env, HOME: home, TEMMO_PG_URL: "postgres://127.0.0.1:9/none" };
  delete env.XDG_CONFIG_HOME;
  delete env.NODE_TEST_CONTEXT; // else the nested run reports to this one and prints nothing

  const run = spawnSync(process.execPath, ["--test", `--test-global-setup=${path.join(ROOT, "test", "helpers", "global-setup.mjs")}`, probe], { cwd: probeDir, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ℹ pass 1$/m, run.stdout);
});

// The empty config dir must not hide the test database's password: PR #328's verify at 76bf1487 failed in the global
// setup with "password authentication failed", because pgUrl read <empty config>/pg-password.
test("the hermetic config keeps the operator's Postgres password file", (t) => {
  const home = tempDir(t, "temmo-op-home-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  const file = path.join(home, ".config", "temmo", "pg-password");
  writeFileSync(file, "secret\n", { mode: 0o600 });
  const env = { HOME: home };
  hermeticConfig(env, tempDir(t, "temmo-cfg-"));
  assert.notEqual(env.XDG_CONFIG_HOME, path.join(home, ".config"));
  assert.equal(pgPasswordFile(env), file);
});

test("the hermetic config leaves an explicit password file alone and names none when the operator has none", (t) => {
  const home = tempDir(t, "temmo-op-home-");
  const set = { HOME: home, TEMMO_PG_PASSWORD_FILE: "/run/secrets/pg" };
  hermeticConfig(set, tempDir(t, "temmo-cfg-"));
  assert.equal(set.TEMMO_PG_PASSWORD_FILE, "/run/secrets/pg");
  const none = { HOME: home };
  hermeticConfig(none, tempDir(t, "temmo-cfg-"));
  assert.equal(none.TEMMO_PG_PASSWORD_FILE, undefined);
});

// test/config.test.mjs calls loadConfig(base) with no HOME in its env, so configDir falls back to os.homedir(), the
// process HOME: the sandbox's ~/.config/temmo/projects.json maps /sandbox/work to its own url and the default-URL test failed.
test("a test under the suite's global setup reads no projects.json from the operator's HOME", (t) => {
  const home = tempDir(t, "temmo-op-home-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root: ROOT, project: "demo", url: "http://host.example:8794" }]));
  const probeDir = tempDir(t, "temmo-probe-");
  const probe = path.join(probeDir, "probe.test.mjs");
  writeFileSync(probe, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    `import { DEFAULT_URL, loadConfig } from ${JSON.stringify(path.join(ROOT, "lib", "config.ts"))};`,
    `test("probe", () => assert.equal(loadConfig({ TEMMO_PROJECT: "demo", TEMMO_PEER: "alice" }, { cwd: ${JSON.stringify(ROOT)} }).url, DEFAULT_URL));`,
  ].join("\n"));
  const env = { ...process.env, HOME: home, TEMMO_PG_PORT: "9" };
  delete env.XDG_CONFIG_HOME;
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", `--test-global-setup=${path.join(ROOT, "test", "helpers", "global-setup.mjs")}`, probe], { cwd: probeDir, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ℹ pass 1$/m, run.stdout);
});

// The runner's own env reaches npm test in a recorded verify; TEMMO_ALLOW_HOST_AGENT=1 there made the /permission tests
// see host full-access as allowed (PR #328 at 63821998: permission-commands and permission-runner-modes failed).
test("a test under the suite's global setup does not inherit the operator's host-agent allowance", (t) => {
  const probeDir = tempDir(t, "temmo-probe-");
  const probe = path.join(probeDir, "probe.test.mjs");
  writeFileSync(probe, [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'test("probe", () => assert.equal(process.env.TEMMO_ALLOW_HOST_AGENT, undefined));',
  ].join("\n"));
  const env = { ...process.env, TEMMO_ALLOW_HOST_AGENT: "1", TEMMO_PG_PORT: "9" };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", `--test-global-setup=${path.join(ROOT, "test", "helpers", "global-setup.mjs")}`, probe], { cwd: probeDir, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ℹ pass 1$/m, run.stdout);
});
