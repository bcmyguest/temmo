// Cursor's two permission gaps: no middle mode, and run-everything only inside OpenShell. Smart Auto is Cursor's own
// classifier (`--auto-review`); run-everything is `--force`, allowed on the host with TEMMO_ALLOW_HOST_AGENT=1, the
// same allowance the other harnesses get. Both argv forms were checked against cursor-agent 2026.12.15 (the flags
// parse before `acp`).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cursorAdapter, { acpArgs } from "../runner/adapters/cursor.mjs";
import { permissionSettings } from "../runner/contract.ts";
import { argv } from "../lib/harness.ts";
import { RUNNER_PERMISSION_MODES } from "../web/lib/permission-modes.js";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
chmodSync(CURSOR, 0o755);

function sandboxEnv(extra = {}) {
  const home = tempDir({ after }, "temmo-cursor-perm-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  return {
    root,
    log: path.join(home, "cursor.log"),
    env: { PATH: process.env.PATH, HOME: home, TEMMO_CURSOR_BIN: CURSOR, FAKE_CURSOR_LOG: path.join(home, "cursor.log"), ...extra },
  };
}

const ctxFor = () => ({ events: [], emit: () => {}, log: () => {}, signal: new AbortController().signal });
const argvs = (log) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((e) => e.kind === "argv") : []);

test("acpArgs carries Smart Auto and run-everything, each before the acp subcommand", () => {
  assert.deepEqual(acpArgs(), ["--trust", "acp"]);
  assert.deepEqual(acpArgs({ autoReview: true }), ["--trust", "--auto-review", "acp"]);
  assert.deepEqual(acpArgs({ force: true }), ["--trust", "--force", "acp"]);
  assert.deepEqual(acpArgs({ autoReview: true, model: "grok-4.7" }), ["--trust", "--auto-review", "--model", "grok-4.7", "acp"]);
  assert.deepEqual(argv("cursor", "acp", { autoReview: true })[1], ["--trust", "--auto-review", "acp"]);
  // --force wins over --auto-review: run-everything is the stronger promise.
  assert.deepEqual(acpArgs({ force: true, autoReview: true }), ["--trust", "--force", "acp"]);
});

test("every ACP start passes --trust, because session/new is refused in an untrusted workspace", () => {
  // Measured on cursor-agent 2026.12.15-99da7c2: session/new in a folder with no recorded trust answers
  // "Workspace Trust Required: ... is not trusted. ... start the ACP server with --trust, --yolo, or -f".
  // A fresh worktree is exactly that case, and a new session usually gets one, so the flag is not optional.
  // Every other Cursor command line in lib/harness.ts already passed it (start, builder, author).
  for (const args of [acpArgs(), acpArgs({ force: true }), acpArgs({ autoReview: true, model: "grok-4.7" })]) {
    assert.equal(args[0], "--trust", `${args.join(" ")} must open the workspace as trusted`);
    assert.equal(args.at(-1), "acp", "--trust is a top-level option, so it comes before the subcommand");
  }
});

test("Smart Auto reaches the CLI as --auto-review on the host", async () => {
  const t = sandboxEnv();
  const handle = await cursorAdapter({ env: t.env }).open(
    { project: "demo", cwd: t.root, place: "folder", permissionMode: "auto", permission: permissionSettings("cursor", "auto").settings, env: t.env }, ctxFor());
  assert.deepEqual(argvs(t.log).at(-1).args, ["--trust", "--auto-review", "acp"]);
  await handle.close();
});

test("run-everything on the host is refused without the allowance and runs with it", async () => {
  const refused = sandboxEnv();
  // The adapter's own check, reached when a record restored with a mode the place rule would refuse is resumed.
  await assert.rejects(cursorAdapter({ env: refused.env }).open(
    { project: "demo", cwd: refused.root, place: "folder", permissionMode: "full-access", permission: { force: true }, env: refused.env }, ctxFor()),
    /TEMMO_ALLOW_HOST_AGENT=1/);
  assert.equal(argvs(refused.log).length, 0, "no CLI starts when the mode is refused");

  const allowed = sandboxEnv({ TEMMO_ALLOW_HOST_AGENT: "1" });
  const handle = await cursorAdapter({ env: allowed.env }).open(
    { project: "demo", cwd: allowed.root, place: "folder", permissionMode: "full-access", permission: permissionSettings("cursor", "full-access", "folder", allowed.env).settings, env: allowed.env }, ctxFor());
  assert.deepEqual(argvs(allowed.log).at(-1).args, ["--trust", "--force", "acp"]);
  await handle.close();
});

test("the place rule names the allowance instead of a dead end, and OpenShell never needs it", () => {
  assert.match(permissionSettings("cursor", "full-access", "folder").error, /TEMMO_ALLOW_HOST_AGENT=1/);
  assert.match(permissionSettings("cursor", "full-access", "worktree").error, /TEMMO_ALLOW_HOST_AGENT=1/);
  assert.equal(permissionSettings("cursor", "full-access", "folder", { TEMMO_ALLOW_HOST_AGENT: "1" }).settings.force, true);
  assert.equal(permissionSettings("cursor", "full-access", "openshell").settings.force, true);
  assert.equal(permissionSettings("cursor", "auto").settings.autoReview, true);
});

test("the browser mirror offers exactly the modes the adapter accepts", async () => {
  const adapter = cursorAdapter({ env: sandboxEnv().env });
  assert.deepEqual(RUNNER_PERMISSION_MODES.cursor, adapter.capabilities.permissionModes);
});
