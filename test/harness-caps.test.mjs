// The browser's per-harness facts must match the adapters, and a session's commands must match who holds it.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { composerActions } from "../web/lib/composer-actions.js";
import { compactBlocked, sendNowEffect, STEERS } from "../web/lib/harness-caps.js";
import { commandSupport, matchArgs, matchCommands } from "../web/lib/slash-commands.js";

const ADAPTERS = new URL("../runner/adapters/", import.meta.url);
const TERMINAL = { runnerHeld: false };
const HELD = { runnerHeld: true };
const OPENSHELL = { runnerHeld: true, mode: { current: "full-access", place: "openshell" } };

const offeredNames = (harness, data) => composerActions(harness, data).filter(entry => entry.status !== "unsupported").map(entry => entry.name);
const values = (harness, text, data) => matchArgs(harness, text, data).options.map(option => option.value);

test("STEERS mirrors every adapter's capabilities.steer", async () => {
  const steers = {};
  for (const file of readdirSync(fileURLToPath(ADAPTERS)).filter(name => /\.(ts|mjs)$/.test(name))) {
    const factory = (await import(new URL(file, ADAPTERS))).default;
    if (typeof factory !== "function") continue;
    const adapter = factory({ env: {} });
    steers[adapter.harness] = adapter.capabilities.steer;
  }
  assert.deepEqual(STEERS, steers);
});

test("Send now says what happens to the running turn", () => {
  for (const peer of ["claude", "codex", "opencode", "pi"]) assert.match(sendNowEffect({ peer, runnerStatus: "running" }), /adds this to the running turn/);
  assert.match(sendNowEffect({ peer: "cursor", runnerStatus: "running" }), /cuts the running turn/);
  for (const peer of Object.keys(STEERS)) assert.match(sendNowEffect({ peer }), /next tool call/, "outside the runner, " + peer);
});

test("Compact is blocked only on a runner-held Cursor session", () => {
  for (const peer of Object.keys(STEERS)) {
    assert.equal(compactBlocked({ peer }), "", "a terminal " + peer + " session takes a request");
    assert.equal(Boolean(compactBlocked({ peer, runnerStatus: "idle" })), peer === "cursor", peer);
  }
});

test("a terminal session offers only the permission commands that reach it", () => {
  assert.deepEqual(offeredNames("claude", TERMINAL), ["compact", "permission", "team-permission", "afk"]);
  assert.deepEqual(offeredNames("codex", TERMINAL), ["compact", "team-permission", "afk"]);
  assert.deepEqual(offeredNames("opencode", TERMINAL), ["compact", "model", "team-permission", "afk"]);
  assert.deepEqual(offeredNames("pi", TERMINAL), ["compact", "team-permission", "afk"]);
  assert.deepEqual(offeredNames("cursor", TERMINAL), ["team-permission", "afk"]);
  assert.match(commandSupport("codex", "mode", TERMINAL).reason, /runs outside it/);
  assert.equal(matchCommands("codex", "perm", [], TERMINAL)[0].status, "unsupported");
  assert.deepEqual(values("codex", "/permission ", TERMINAL), []);
});

test("a runner-held or unknown session keeps the commands its harness supports", () => {
  for (const harness of Object.keys(STEERS)) assert.deepEqual(offeredNames(harness, HELD), offeredNames(harness));
  assert.ok(["mode", "permission"].every(name => offeredNames("codex", HELD).includes(name)));
});

test("in OpenShell /permission and /mode list only the values that set full-access", () => {
  assert.deepEqual(values("codex", "/mode ", OPENSHELL), ["full-access"]);
  assert.deepEqual(values("claude", "/mode ", OPENSHELL), ["full-access", "bypassPermissions"]);
  assert.deepEqual(values("opencode", "/permission ", OPENSHELL), ["full-access", "bypassPermissions"]);
});
