import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageAndUpload } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");

test("a builder sandbox gets the .worktreeinclude files one at a time through the 0600 upload, never in argv", async (t) => {
  chmodSync(OPENSHELL, 0o755);
  const dir = tempDir(t, "temmo-wtinc-sb-");
  const clone = path.join(dir, "clone");
  mkdirSync(clone);
  writeFileSync(path.join(clone, "README.md"), "x\n");
  const tools = path.join(dir, "tools");
  const home = path.join(dir, "home");
  const tree = path.join(dir, "tree");
  for (const d of [tools, home, tree]) mkdirSync(d);
  const env = path.join(dir, "env-source");
  writeFileSync(env, "TOKEN=never-print-me\n", { mode: 0o600 });
  const cert = path.join(dir, "dev.pem");
  writeFileSync(cert, "PEM-never-print-me\n", { mode: 0o600 });
  // The clone's workdir is a host path under this test's dir, so the fake's exec only creates directories there.
  const workdir = path.join(dir, "work", "clone");
  const log = path.join(dir, "argv.log");
  const fsRoot = path.join(dir, "fs");
  const logs = [];
  await stageAndUpload({
    openshell: OPENSHELL,
    env: { ...process.env, FAKE_OPENSHELL_LOG: log, FAKE_OPENSHELL_ROOT: fsRoot },
    sandbox: "b-test", log: (line) => logs.push(line),
    staged: { clone, tools, home, workdir, includes: [{ file: env, rel: ".env" }, { file: cert, rel: "certs/local/dev.pem" }] },
    layout: { dir: "/sandbox/agent", tree, authDir: "/sandbox/home/.x" },
    style: {}, authMissing: "no login", secretTmp: "temmo-wtinc-test-",
  });
  const inSandbox = (rel) => path.join(fsRoot, "b-test", workdir.replace(/^\/+/, ""), rel);
  assert.equal(readFileSync(inSandbox(".env"), "utf8"), "TOKEN=never-print-me\n");
  assert.equal(readFileSync(inSandbox("certs/local/dev.pem"), "utf8"), "PEM-never-print-me\n");
  assert.equal(statSync(inSandbox(".env")).mode & 0o777, 0o600);
  const argv = existsSync(log) ? readFileSync(log, "utf8") : "";
  assert.ok(argv.includes("upload"), "the copies went up through sandbox upload");
  assert.ok(!argv.includes("never-print-me"), "no secret content in argv");
  assert.ok(!logs.join("\n").includes("never-print-me"), "no secret content in the log");
});
