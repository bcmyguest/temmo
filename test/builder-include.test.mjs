// .worktreeinclude files reach a builder sandbox through the 0600 secret path, checked against the host copy, and their
// contents never reach argv or the log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { uploadIncluded } from "../lib/builder/stage.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);
const SECRET = "TOKEN=builder-never-print-me";

test("uploadIncluded lands a gitignored file in the builder workdir, nested directories made, with no content in argv or the log", async (t) => {
  const home = tempDir(t, "temmo-binclude-");
  const repo = path.join(home, "repo");
  mkdirSync(path.join(repo, "local", "deep"), { recursive: true });
  writeFileSync(path.join(repo, ".env"), SECRET + "\n", { mode: 0o600 });
  writeFileSync(path.join(repo, "local", "deep", "cert"), "C\n");
  const log = path.join(home, "openshell.log");
  const state = path.join(home, "openshell.json");
  writeFileSync(state, JSON.stringify({ sandboxes: [{ name: "b-test", phase: "Ready", labels: {} }] }));
  const env = { PATH: process.env.PATH, HOME: home, FAKE_OPENSHELL_LOG: log, FAKE_OPENSHELL_STATE: state };
  const builder = { sandbox: "b-test", root: repo };
  const staged = { workdir: "/sandbox/work/wt" };
  await uploadIncluded(builder, staged, ".env", { openshell: OPENSHELL, env });
  await uploadIncluded(builder, staged, "local/deep/cert", { openshell: OPENSHELL, env });
  const inSandbox = path.join(home, "sandboxes", "b-test", "work", "wt");
  assert.equal(readFileSync(path.join(inSandbox, ".env"), "utf8"), SECRET + "\n");
  assert.equal(readFileSync(path.join(inSandbox, "local", "deep", "cert"), "utf8"), "C\n");
  const calls = readFileSync(log, "utf8");
  assert.equal(calls.includes("builder-never-print-me"), false, "the secret never appears in argv or the fake's argv log");
});
