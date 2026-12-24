import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NEXT_OUTPUT = `> Build error occurred
Error: Turbopack build failed with 1 errors:
./web/app/page.jsx:3:1
Module not found: Can't resolve '@/lib/run-row'
    at async Span.traceAsyncFn (next/dist/trace/trace.js:157:20)
`;

async function setupWithBuild(t, code, { leftover = false, argv = [], env = {} } = {}) {
  const home = tempDir(t, "temmo-setup-ui-");
  const units = path.join(home, ".config", "systemd", "user");
  if (leftover) { mkdirSync(units, { recursive: true }); writeFileSync(path.join(units, "temmo-ui.service"), "# mine\n"); }
  const calls = [];
  let text = "";
  let asked = 0;
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (args[0]?.endsWith("build-ui.mjs")) return { code, stdout: "", stderr: NEXT_OUTPUT };
    const systemd = { "is-active": "active\n", show: `{ argv[]=node ${home}/web }\n` };
    return { code: 0, stdout: (cmd === "systemctl" && systemd[args[1]]) || "", stderr: "" };
  };
  const exit = await setup(["--agent", "cursor", ...argv], {
    env: { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1", ...env }, home, root: home, run, out: { write: (s) => { text += s; } },
    // The real probes would ask the services of the machine that runs the tests; the UI answers from its second probe on.
    answers: { bus: async () => true, runner: async () => true, ui: async () => ++asked > 1 },
    which: (bin) => (bin === "systemctl" ? "/bin/systemctl" : ""),
  });
  return { exit, text, calls, unit: existsSync(path.join(units, "temmo-ui.service")) };
}

test("a failed UI build makes setup exit 1 with the cause, and prints no phone steps", async (t) => {
  const { exit, text, unit } = await setupWithBuild(t, 1);
  assert.equal(exit, 1);
  assert.match(text, /^ui: build failed: Module not found: Can't resolve '@\/lib\/run-row'$/m);
  assert.doesNotMatch(text, /tailscale/);
  assert.equal(unit, false);
});

test("a UI that builds is installed and setup exits 0", async (t) => {
  const { exit, text, unit } = await setupWithBuild(t, 0);
  assert.equal(exit, 0);
  assert.match(text, /^ui: running on /m);
  assert.equal(unit, true);
});

test("a leftover UI unit without a build gets the build and a restart, and a failed one exits 1", async (t) => {
  const { exit, text, calls } = await setupWithBuild(t, 0, { leftover: true });
  assert.equal(exit, 0);
  assert.match(text, /^ui: kept .*temmo-ui\.service; restarted; running on /m);
  assert.ok(calls.includes("systemctl --user restart temmo-ui"));
  assert.equal((await setupWithBuild(t, 1, { leftover: true })).exit, 1);
});

test("--no-ui installs no UI, but an upgrade still builds and restarts an installed one", async (t) => {
  const builds = (calls) => calls.filter((c) => c.includes("build-ui.mjs")).length;
  const fresh = await setupWithBuild(t, 0, { argv: ["--no-ui"], env: { TEMMO_SETUP_COPIED: "1" } });
  assert.equal(fresh.unit, false);
  assert.equal(builds(fresh.calls), 0);
  const upgraded = await setupWithBuild(t, 0, { argv: ["--no-ui"], env: { TEMMO_SETUP_COPIED: "1" }, leftover: true });
  assert.equal(builds(upgraded.calls), 1);
  assert.match(upgraded.text, /^ui: kept .*; restarted on the new version; running on /m);
});
