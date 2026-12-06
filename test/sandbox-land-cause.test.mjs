// syncBackWork's land refusal names the cause: a sandbox download that fails (the path is not in the sandbox) reaches the error.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSandbox } from "../lib/sandbox.ts";
import { syncBackWork } from "../lib/sandbox-claims.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);

test("a land that cannot download the sandbox clone says why in its refusal", async () => {
  const home = tempDir({ after }, "temmo-land-cause-");
  const cwd = path.join(home, "repo");
  mkdirSync(cwd); // no .git here, so the land takes the download branch
  const env = {
    PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, HOME: home, TEMMO_OPENSHELL_BIN: OPENSHELL,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  await ensureSandbox({ openshell: OPENSHELL, env, name: "box" });
  // The status check passes (clean), and nothing was ever uploaded to the sandbox, so the download has no source.
  const exec = async () => ({ code: 0, stdout: "", stderr: "" });
  await assert.rejects(
    syncBackWork({ openshell: OPENSHELL, env, exec, sandbox: "box", cwd, log: () => {}, landing: { label: "test", trailer: "" } }),
    (error) => {
      assert.match(error.message, /^could not copy the sandbox commits to the host worktree: /);
      assert.match(error.message, /sandbox download failed: /);
      return true;
    },
  );
});
