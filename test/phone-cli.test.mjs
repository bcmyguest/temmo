import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { runCli } from "../lib/cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("runCli dispatches phone with the CLI's stdio and env", async (t) => {
  const home = tempDir(t, "temmo-phone-cli-");
  // An empty directory inside the scratch folder stands in for "no tailscale": never /usr/bin or /bin, so a
  // real Tailscale on the developer's machine cannot be reached (and defaults.json is missing, so phone exits
  // before it looks for tailscale anyway).
  const emptyBin = path.join(home, "empty-bin");
  mkdirSync(emptyBin);
  const errLines = [];
  const code = await runCli(["phone", "--status"], {
    env: { HOME: home, PATH: emptyBin },
    stderr: { write: (s) => { errLines.push(s); } },
  });
  assert.equal(code, 1);
  assert.match(errLines.join(""), /no origin stored yet/);
});

test("help lists phone", async (t) => {
  const outLines = [];
  const code = await runCli(["help"], { env: {}, stdout: { write: (s) => { outLines.push(s); } } });
  assert.equal(code, 0);
  assert.match(outLines.join(""), /phone \[--yes \| --status \| --off\]/);
});
