import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTests } from "../scripts/run-tests.mjs";
import { tempDir } from "./helpers/tmp.mjs";

// A fake child: records what it was given, and reports the scratch HOME as it existed while it ran.
function fakeChild(status, seen) {
  return (cmd, args, options) => {
    const home = options.env.HOME;
    const pgFile = path.join(options.env.XDG_CONFIG_HOME, "temmo", "pg-password");
    const pgPassword = existsSync(pgFile) ? readFileSync(pgFile, "utf8") : undefined;
    seen.push({ cmd, args, options, pgPassword, homeExisted: existsSync(home), xdgExisted: existsSync(options.env.XDG_CONFIG_HOME) });
    return { status, signal: null, error: undefined };
  };
}

test("npm test runs node --test under a scratch HOME, never the operator's real home", (t) => {
  const real = tempDir(t, "temmo-real-home-");
  mkdirSync(path.join(real, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(real, ".config", "temmo", "projects.json"), "[]");
  const seen = [];
  const status = runTests(["test/config.test.mjs"], { run: fakeChild(0, seen), env: { HOME: real, PATH: "/usr/bin" } });
  assert.equal(status, 0);
  assert.equal(seen.length, 1);
  const { args, options } = seen[0];
  const home = options.env.HOME;
  assert.notEqual(home, real);
  assert.ok(home.startsWith(tmpdir()), home + " is not under " + tmpdir());
  assert.equal(options.env.XDG_CONFIG_HOME, path.join(home, ".config"));
  assert.equal(options.env.XDG_DATA_HOME, path.join(home, ".local", "share"));
  assert.equal(options.env.XDG_STATE_HOME, path.join(home, ".local", "state"));
  assert.equal(options.env.CODEX_HOME, path.join(home, ".codex"));
  assert.equal(seen[0].homeExisted, true, "the scratch HOME exists while the tests run");
  assert.equal(seen[0].xdgExisted, true, "XDG_CONFIG_HOME exists while the tests run");
  assert.equal(existsSync(home), false, "the scratch HOME is removed after the run");
  assert.ok(args.includes("--test"));
  assert.ok(args.includes("--test-global-setup=test/helpers/global-setup.mjs"));
  assert.ok(args.includes("--test-timeout=300000"));
  assert.ok(args.includes("--test-concurrency=8"), "files run at most 8 at a time, so a loaded host does not time out the runner tests");
  assert.equal(args.at(-1), "test/config.test.mjs", "file arguments are passed through");
});

test("the child's exit code is the result: failures and signals are not swallowed", (t) => {
  const env = { HOME: tempDir(t, "temmo-real-home-"), PATH: "/usr/bin" };
  assert.equal(runTests([], { run: fakeChild(0, []), env }), 0);
  assert.equal(runTests([], { run: fakeChild(1, []), env }), 1);
  assert.equal(runTests([], { run: fakeChild(3, []), env }), 3);
  const killed = () => ({ status: null, signal: "SIGTERM", error: undefined });
  assert.equal(runTests([], { run: killed, env }), 1);
});

test("the scratch HOME is removed even when the child cannot start", (t) => {
  const env = { HOME: tempDir(t, "temmo-real-home-"), PATH: "/usr/bin" };
  const seen = [];
  const missing = (cmd, args, options) => {
    seen.push(options.env.HOME);
    return { status: null, signal: null, error: new Error("spawn failed") };
  };
  assert.throws(() => runTests([], { run: missing, env }), /spawn failed/);
  assert.equal(seen.length, 1);
  assert.equal(existsSync(seen[0]), false, "the scratch HOME is removed after a failed spawn");
});

test("caller env passes through; only HOME, XDG and CODEX_HOME are isolated", (t) => {
  const real = tempDir(t, "temmo-real-home-");
  const env = { HOME: real, PATH: "/usr/bin", TEMMO_PG_PORT: "5544", TEMMO_PG_PASSWORD_FILE: "/x/pg", CI: "true", CHROME_PATH: "/opt/chrome", FC_RUNS: "3", UPDATE_SURFACE_GOLDEN: "1" };
  const seen = [];
  runTests([], { run: fakeChild(0, seen), env });
  const child = seen[0].options.env;
  assert.equal(child.TEMMO_PG_PORT, "5544", "a caller's Postgres port is kept, so the Postgres tests run");
  assert.equal(child.TEMMO_PG_PASSWORD_FILE, "/x/pg");
  assert.equal(child.CI, "true");
  assert.equal(child.CHROME_PATH, "/opt/chrome");
  assert.equal(child.FC_RUNS, "3");
  assert.equal(child.UPDATE_SURFACE_GOLDEN, "1");
  assert.notEqual(child.HOME, real);
});

test("an existing pg-password is copied into the scratch config, so Postgres tests can authenticate", (t) => {
  const real = tempDir(t, "temmo-real-home-");
  mkdirSync(path.join(real, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(real, ".config", "temmo", "pg-password"), "secret\n");
  const seen = [];
  runTests([], { run: fakeChild(0, seen), env: { HOME: real, PATH: "/usr/bin" } });
  assert.equal(seen[0].pgPassword, "secret\n", "the child sees the password in its scratch config");
  assert.equal(existsSync(path.join(seen[0].options.env.XDG_CONFIG_HOME, "temmo", "pg-password")), false, "the copy is removed after the run");
});

test("the operator's session identity (TEMMO_OWNED, TEMMO_PARENT, ...) stays out; TEMMO_PG_* and TEMMO_BROWSER_TEST pass", (t) => {
  const env = { HOME: tempDir(t, "temmo-real-home-"), PATH: "/usr/bin", TEMMO_OWNED: "1", TEMMO_PARENT: "x", TEMMO_MANAGED: "1", TEMMO_PATTERN_ROLE: "feature", TEMMO_PG_PORT: "5544", TEMMO_BROWSER_TEST: "1" };
  const seen = [];
  runTests([], { run: fakeChild(0, seen), env });
  const child = seen[0].options.env;
  for (const k of ["TEMMO_OWNED", "TEMMO_PARENT", "TEMMO_MANAGED", "TEMMO_PATTERN_ROLE"]) assert.equal(child[k], undefined, k + " is stripped");
  assert.equal(child.TEMMO_PG_PORT, "5544");
  assert.equal(child.TEMMO_BROWSER_TEST, "1");
});
