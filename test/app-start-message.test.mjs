// A message that started a session from the app reads as the operator's own: no terminal label, no notes meant for the agent.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { publishActivity } from "../lib/activity.ts";
import { loadConfig } from "../lib/config.ts";
import { withoutAgentNotes } from "../lib/machine-prompt.ts";
import { SANDBOX_GIT_NOTE } from "../lib/sandbox-pr.ts";
import { ownedSelfNote, spawnSelfNote } from "../lib/spawn.ts";
import { writeState } from "../lib/state.ts";
import { setupNote } from "../lib/worktree-setup.ts";
import { createUi } from "../web/server/ui.ts";
import { turnSummary } from "../web/lib/chat-turns.js";
import { terminalMessages } from "../web/lib/operator-messages.js";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

delete process.env.TEMMO_WAKE;
const ADDRESS = "claude#0123456789abcdef";

test("the notes temmo appends for the agent go; the operator's words and a failed setup stay", () => {
  const failed = setupNote({ ran: true, ok: false, file: "setup", detail: "npm ci exited 1:\n\nno space left" });
  for (const note of [ownedSelfNote(ADDRESS), spawnSelfNote(ADDRESS), SANDBOX_GIT_NOTE, "\n\n<temmo-lessons>\nLessons\n- one\n</temmo-lessons>"]) {
    assert.equal(withoutAgentNotes("Fix the login page.\n\nKeep the tests." + note), "Fix the login page.\n\nKeep the tests.");
    assert.equal(withoutAgentNotes("Fix it." + note + failed), "Fix it." + failed);
  }
  assert.equal(withoutAgentNotes("Why does it say [temmo] This sandbox has no git remote: here?"), "Why does it say [temmo] This sandbox has no git remote: here?");
  assert.equal(turnSummary({ input: "Fix it." + SANDBOX_GIT_NOTE }, []), "Fix it.");
});

test("a prompt with notes still matches the operator message it echoes", () => {
  const prompts = [{ id: "a", time: 100, agent: ADDRESS, input: "Fix it." + SANDBOX_GIT_NOTE }];
  assert.deepEqual(terminalMessages(prompts, [{ from: "operator", to: ADDRESS, body: "Fix it.", time: 99 }]), []);
});

test("in a session the runner holds, the first prompt is the operator's message, read and without a terminal label", async t => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const cfg = loadConfig(env);
  const bob = loadConfig(peerEnv(fake, { peer: "bob" }));
  const held = "0123456789abcdef", typed = "fedcba9876543210";
  writeState(join(cfg.stateDir, cfg.project, "owned", held + ".json"),
    { v: 1, label: held, address: "bob#" + held, peer: "bob", session: held, status: "running", cwd: cfg.stateDir, updatedAt: Date.now() });
  for (const session of [held, typed]) await publishActivity({ ...bob, session }, "claude", [{ type: "prompt", input: "Fix it." + SANDBOX_GIT_NOTE }]);
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  for (const [session, terminal, receipt] of [[held, undefined, "read"], [typed, true, undefined]]) {
    const to = "bob#" + session;
    const { messages } = await stateWhere(ui, "session=" + encodeURIComponent(to), state => state.messages.length > 0);
    assert.deepEqual(messages.map(item => [item.from, item.to, item.body, item.terminal, item.receipt]), [["operator", to, "Fix it.", terminal, receipt]]);
  }
});
