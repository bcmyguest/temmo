import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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

async function setupWithBuild(t, code) {
  const home = tempDir(t, "temmo-setup-ui-");
  let text = "";
  let asked = 0;
  const run = (cmd, args) => (cmd === "systemctl" && args[1] === "is-active" ? { code: 0, stdout: "active\n", stderr: "" } : args[0]?.endsWith("build-ui.mjs") ? { code, stdout: "", stderr: NEXT_OUTPUT } : { code: 0, stdout: "", stderr: "" });
  const exit = await setup(["--agent", "cursor"], {
    env: { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1" }, home, root: home, run, out: { write: (s) => { text += s; } },
    // The real probes would ask the services of the machine that runs the tests; the UI answers from its second probe on.
    answers: { bus: async () => true, runner: async () => true, ui: async () => ++asked > 1 },
    which: (bin) => (bin === "systemctl" ? "/bin/systemctl" : ""),
  });
  return { exit, text, unit: existsSync(path.join(home, ".config", "systemd", "user", "temmo-ui.service")) };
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
