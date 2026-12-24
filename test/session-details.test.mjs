// The facts behind the chat header: the short model name, the whole task and the sandbox a session runs in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { builderSandbox } from "../lib/builder/state.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { harnessSandboxName, teamSandboxName } from "../lib/sandbox.ts";
import { modelName } from "../web/lib/model-name.ts";
import { ownedSandbox, sessionDetails, taskText } from "../web/server/session-details.ts";

test("a Claude model reads as family and version; any other id only loses its provider", () => {
  for (const [id, name] of [["claude-opus-5-6", "Opus 5.6"], ["claude-opus-5-6[1m]", "Opus 5.6"], ["github-copilot/claude-sonnet-5.5", "Sonnet 5.5"],
    ["claude-opus-5-20250805", "Opus 5"], ["claude-opus-5-6-thinking-high", "Opus 5.6"], ["gpt-5.5-codex", "gpt-5.5-codex"], ["opencode/big-pickle", "big-pickle"], ["", ""]]) assert.equal(modelName(id), name);
});

test("the task is the prompt its title was cut from, never a later prompt", () => {
  assert.equal(taskText("Review the changes", "Review  the changes\nand fix them"), "Review  the changes\nand fix them");
  assert.equal(taskText("Review the changes", "ok, do that"), "Review the changes");
  assert.equal(taskText("", "ok"), "");
});

test("a session's sandbox is its builder's, its team's or its harness's; a host session has none", () => {
  const owned = fields => ({ v: 1, label: "a", status: "idle", updatedAt: 0, ...fields });
  assert.equal(ownedSandbox("p", "claude", owned({ place: "folder" })), "");
  assert.equal(ownedSandbox("p", "claude", owned({ place: "openshell", patternRun: "r" })), harnessSandboxName("claude", "p"));
  assert.equal(ownedSandbox("p", "cursor", owned({ place: "openshell", patternRun: "r" })), teamSandboxName("p", "r"));
  assert.equal(ownedSandbox("p", "claude", owned({ place: "openshell", cwd: "/w/p-box-0123abcd" })), harnessSandboxName("claude", "p/0123abcd"));
  assert.equal(ownedSandbox("p", "codex", owned({ place: "openshell", builder: "task-1-abcdef" })), builderSandbox("task-1-abcdef"));
});

test("only a thread's lead has the thread's task, and a run's id is no task", t => {
  const cfg = { stateDir: tempDir(t, "session-details-"), project: "p" };
  const thread = title => [{ title, leadSession: "claude#a", sessions: ["claude#a", "codex#b"] }];
  assert.deepEqual(sessionDetails(cfg, "claude#a", null, thread("Fix the build"), "Fix the build now"), { task: "Fix the build now" });
  assert.deepEqual(sessionDetails(cfg, "codex#b", null, thread("Fix the build"), "Review it"), {});
  assert.deepEqual(sessionDetails(cfg, "claude#a", null, thread("run 3f2a"), ""), {});
});
