import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { NOTIFY_TYPES, notifyType, pushWanted, readNotifyPrefs, writeNotifyPrefs } from "../lib/notify-prefs.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("each push kind maps to its switch: approvals, choices and questions are decisions", () => {
  assert.deepEqual(NOTIFY_TYPES, ["decision", "message"]);
  assert.deepEqual(["approval", "choice", "question", "message"].map(notifyType), ["decision", "decision", "decision", "message"]);
});

test("with nothing stored every type is on and no project is muted", (t) => {
  const env = { XDG_CONFIG_HOME: tempDir(t, "notify-prefs-") };
  assert.deepEqual(readNotifyPrefs(env), { off: [], muted: [] });
  assert.equal(pushWanted(readNotifyPrefs(env), "demo", "question"), true);
});

test("a type switched off stops only its own kinds, and switching it on restores them", (t) => {
  const env = { XDG_CONFIG_HOME: tempDir(t, "notify-prefs-") };
  writeNotifyPrefs(env, { type: "decision", on: false });
  const prefs = readNotifyPrefs(env);
  assert.deepEqual(prefs.off, ["decision"]);
  assert.equal(pushWanted(prefs, "demo", "approval"), false);
  assert.equal(pushWanted(prefs, "demo", "choice"), false);
  assert.equal(pushWanted(prefs, "demo", "message"), true);
  writeNotifyPrefs(env, { type: "decision", on: true });
  assert.deepEqual(readNotifyPrefs(env).off, []);
});

test("a muted project sends no push of any type while other projects still do", (t) => {
  const env = { XDG_CONFIG_HOME: tempDir(t, "notify-prefs-") };
  writeNotifyPrefs(env, { project: "demo", mute: true });
  writeNotifyPrefs(env, { project: "demo", mute: true });
  const prefs = readNotifyPrefs(env);
  assert.deepEqual(prefs.muted, ["demo"], "muting twice stores the project once");
  for (const kind of ["approval", "question", "message"]) assert.equal(pushWanted(prefs, "demo", kind), false);
  assert.equal(pushWanted(prefs, "other", "question"), true);
  writeNotifyPrefs(env, { project: "demo", mute: false });
  assert.deepEqual(readNotifyPrefs(env).muted, []);
});

test("an unknown type or a bad value is refused with 400 and leaves the file as it was", (t) => {
  const env = { XDG_CONFIG_HOME: tempDir(t, "notify-prefs-") };
  writeNotifyPrefs(env, { type: "message", on: false });
  assert.throws(() => writeNotifyPrefs(env, { type: "loud", on: false }), { status: 400 });
  assert.throws(() => writeNotifyPrefs(env, { type: "message", on: "no" }), { status: 400 });
  assert.throws(() => writeNotifyPrefs(env, { project: "", mute: true }), { status: 400 });
  assert.throws(() => writeNotifyPrefs(env, {}), { status: 400 });
  assert.deepEqual(readNotifyPrefs(env), { off: ["message"], muted: [] });
});

test("a damaged file reads as the defaults, keeping only known types and string projects", (t) => {
  const xdg = tempDir(t, "notify-prefs-bad-");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "notify.json"), JSON.stringify({ off: ["loud", "message"], muted: [3, "demo"] }));
  assert.deepEqual(readNotifyPrefs({ XDG_CONFIG_HOME: xdg }), { off: ["message"], muted: ["demo"] });
  writeFileSync(path.join(xdg, "temmo", "notify.json"), "{not json");
  assert.deepEqual(readNotifyPrefs({ XDG_CONFIG_HOME: xdg }), { off: [], muted: [] });
});
