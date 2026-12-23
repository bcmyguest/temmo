// One turn names its agent once: which chat entries continue the turn above them, and which session names are only a first prompt.
import assert from "node:assert/strict";
import { test } from "node:test";
import { markTurns } from "../web/lib/chat-turns.js";
import { chatName } from "../web/lib/thread-groups.ts";

const AGENT = "claude#1111111111111111";
const row = (type, agent = AGENT) => ({ activity: { type, agent } });
const message = (from, fields = {}) => ({ message: { id: "m", from, body: "x", ...fields } });
const continued = entries => markTurns(entries).map(entry => Boolean(entry.continued));

test("rows and replies of one agent continue its turn until someone else speaks", () => {
  assert.deepEqual(continued([row("text"), row("group"), message(AGENT), message("operator"), row("text"), row("text", "codex#2222222222222222")]),
    [false, true, true, false, false, false]);
});

test("a final reply ends the turn, and a marker row or a card breaks it", () => {
  assert.deepEqual(continued([row("text"), message(AGENT, { id: "final:1" }), row("text"), row("compact"), row("text"), message(AGENT, { kind: "Approval" }), row("group")]),
    [false, true, false, false, false, false, false]);
});

test("a name made from the first prompt is no name; a folder, a harness title or an identity is", () => {
  assert.equal(chatName({ id: AGENT, name: "HAL: fix the retry", generatedName: true }), "");
  assert.equal(chatName({ id: AGENT, name: "HAL", generatedName: true }), "HAL");
  assert.equal(chatName({ id: AGENT, name: "Docs: fix the retry" }), "Docs: fix the retry");
  assert.equal(chatName({ id: AGENT, name: "HAL: fix", generatedName: true, identityName: "Retry" }), "Retry");
});
