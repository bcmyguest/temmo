import assert from "node:assert/strict";
import { test, after } from "node:test";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

function spies() {
  const home = tempDir({ after }, "temmo-setup-help-");
  const calls = [];
  let text = "";
  const opts = {
    env: { HOME: home, PATH: "/bin" },
    home,
    out: { write: (s) => { text += s; } },
    run: (cmd, args) => { calls.push(["run", cmd, ...args].join(" ")); return { code: 0, stdout: "", stderr: "" }; },
    which: (bin) => { calls.push(["which", bin].join(" ")); return "/bin/" + bin; },
  };
  return { home, calls, opts, text: () => text };
}

for (const flag of ["--help", "-h"]) {
  test(`setup ${flag} prints the usage, names --port as the bus port, and changes nothing`, async () => {
    const s = spies();
    assert.equal(await setup([flag], s.opts), 0);
    assert.match(s.text(), /usage: temmo setup/);
    assert.match(s.text(), /--port N[^\n]*bus/);
    assert.match(s.text(), /127\.0\.0\.1:N/);
    assert.match(s.text(), /8794/);
    assert.deepEqual(s.calls, []);
  });
}
