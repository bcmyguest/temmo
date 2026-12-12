// The signed-approval live test in auto mode is written up in docs/approvals.md; the host run is the operator's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("approvals.md holds the signed-approval live test section with its host steps and a result table", async () => {
  const doc = await readFile(`${root}docs/approvals.md`, "utf8");
  const start = doc.indexOf("### Live test: signed approval in auto mode (Claude)");
  assert.notEqual(start, -1, "missing the live test section");
  const body = doc.indexOf("\n", start) + 1;
  const next = doc.slice(body).search(/^#{1,3} /m);
  const section = doc.slice(start, next === -1 ? undefined : body + next);
  assert.match(section, /request_approval/);
  assert.match(section, /permissionDecision/);
  assert.match(section, /"permissionDecision":"allow"|permissionDecision: "allow"/);
  assert.match(section, /Claude Code version/);
  assert.match(section, /auto-mode result/i);
  assert.match(section, /~\/ai-collab/, "missing the folder to run in");
  // The probe edits a tracked test file, so auto mode has a real existing test to block; an untracked new file proves nothing.
  assert.doesNotMatch(section, /live-probe/, "the probe must not create a new untracked file");
  assert.match(section, /Edit test\/approvals-skip\.test\.mjs/, "missing the exact prompt to paste");
  assert.match(section, /git checkout -- test\/approvals-skip\.test\.mjs/, "missing the line that restores the probed file");
  assert.match(section, /inconclusive/, "a run with no block must count as inconclusive");
  assert.match(section, /request_approval/);
  assert.match(section, /--debug/, "missing how to capture the hook output");
  assert.match(section, /ask_question/, "missing the operator hand-off");
  assert.match(section, /option B/);
  // The operator's host steps are one command per line inside a shell code block.
  const block = section.match(/```sh\n([\s\S]*?)```/);
  assert.ok(block, "missing the sh code block of host commands");
  const lines = block[1].trim().split("\n");
  assert.ok(lines.length >= 3, "expected at least three host command lines");
  for (const line of lines) assert.doesNotMatch(line, /&&|;\s/, `one command per line: ${line}`);
});
