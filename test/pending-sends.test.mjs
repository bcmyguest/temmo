import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingSend, unconfirmed } from "../web/lib/pending-sends.ts";

const mine = (id, body) => ({ id, body, from: "operator" });
const send = (messages, id, body, view = "v") => pendingSend(messages, { id, view, operator: "operator", to: "claude#1", body, time: 1 });

test("a sent message stays pending until the server returns its copy", () => {
  const chat = [mine("old", "go")];
  const pending = [send(chat, "p1", "go")];
  assert.deepEqual(unconfirmed(pending, chat, "v").map(item => item.id), ["p1"]);
  assert.deepEqual(unconfirmed(pending, [...chat, { id: "a", body: "go", from: "claude#1" }], "v").length, 1, "an agent's same text is not the copy");
  assert.deepEqual(unconfirmed(pending, [...chat, mine("new", "go\n")], "v"), []);
});

test("two sends of one text wait for two copies", () => {
  const pending = [send([], "p1", "go"), send([], "p2", "go")];
  assert.equal(unconfirmed(pending, [mine("a", "go")], "v").length, 1);
  assert.equal(unconfirmed(pending, [mine("a", "go"), mine("b", "go")], "v").length, 0);
});

test("a pending message shows only in the view it was sent from", () => {
  assert.equal(unconfirmed([send([], "p1", "go")], [], "other").length, 0);
});
