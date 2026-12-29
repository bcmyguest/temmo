import assert from "node:assert/strict";
import { test, after } from "node:test";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

// The same fakes test/setup.test.mjs uses: a scratch HOME, a fake run and which, and captured output.
function harness(bins) {
  const home = tempDir({ after }, "temmo-setup-noui-steps-");
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    // systemd says the units are active, so the answers fakes above decide whether each part works.
    if (cmd.endsWith("openshell")) return { code: 0, stdout: `{"sandboxes":[]}`, stderr: "" };
    return { code: 0, stdout: cmd === "systemctl" && args[1] === "is-active" ? "active\n" : "", stderr: "" };
  };
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  let text = "";
  const out = { write: (s) => { text += s; } };
  return {
    home, calls, text: () => text,
    opts: {
      env: { HOME: home, PATH: "/bin", TEMMO_PG_PORT: "1" }, home, out, run, which,
      // The real probes would ask the services of the machine that runs the tests; here they all answer.
      answers: { bus: async () => true, runner: async () => true, ui: async () => true },
    },
  };
}

test("--no-ui leaves the phone access steps out of the output", async () => {
  const h = harness(["systemctl", "claude", "openshell"]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.doesNotMatch(h.text(), /Phone access/);
  assert.doesNotMatch(h.text(), /tailscale serve/);
  assert.doesNotMatch(h.text(), /TEMMO_UI_ORIGIN/);
  assert.doesNotMatch(h.text(), /follow the phone steps above/);
});

test("without --no-ui the phone access steps stay as they are", async () => {
  const h = harness(["systemctl", "claude", "openshell"]);
  assert.equal(await setup([], h.opts), 0);
  assert.match(h.text(), /Phone access \(setup changes nothing on your network\):/);
  assert.match(h.text(), /tailscale serve --bg --https=443 http:\/\/127\.0\.0\.1:8795/);
  assert.match(h.text(), /follow the phone steps above/);
});
