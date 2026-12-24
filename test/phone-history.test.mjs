// The steps behind a phone's Back: a panel sheet sits over its chat, and closing it is the step back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatUnder, isChat, phoneSteps } from "../web/lib/phone-history.js";
import { parseSelection } from "../web/lib/selection.js";

const CHAT = "project=p&level=session&harness=claude&session=claude%231111111111111111";
const UNDER = CHAT + "&tab=activity";
const DIFF = CHAT + "&tab=diff";

test("a panel link has its chat under it; a chat alone has none", () => {
  assert.equal(chatUnder(DIFF), UNDER);
  assert.equal(chatUnder(CHAT), "");
  assert.equal(chatUnder("home"), "");
});

test("opening a session on its Diff puts the chat under the sheet", () => {
  assert.deepEqual(phoneSteps("home", DIFF), [["push", UNDER], ["push", DIFF]]);
  assert.deepEqual(phoneSteps(CHAT, DIFF), [["replace", UNDER], ["push", DIFF]]);
});

test("another tab stays on the sheet's step; closing it goes back, or replaces it when no chat is under it", () => {
  assert.deepEqual(phoneSteps(DIFF, CHAT + "&tab=pr"), [["replace", CHAT + "&tab=pr"]]);
  assert.deepEqual(phoneSteps(DIFF, UNDER, UNDER), [["back", UNDER]]);
  assert.deepEqual(phoneSteps(DIFF, UNDER, "home"), [["replace", UNDER]]);
  assert.deepEqual(phoneSteps(DIFF, "home", UNDER), [["push", "home"]]);
});

test("project, session and thread chats are chats; the session list and other levels are not", () => {
  const chat = hash => isChat(parseSelection(hash));
  assert.ok(chat(CHAT) && chat("project=p") && chat("project=p&level=thread&thread=th_00000000000000a1"));
  assert.ok(!chat("project=p&level=session") && !chat("home") && !chat("project=p&level=tasks") && !chat("inbox"));
  assert.ok(!chat("project=p&level=threads") && !chat("level=threads") && !chat("level=projects&from=chat"));
});
