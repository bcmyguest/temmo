// The PR panel's message when gh is missing: a sentence naming the install, and any other error passes through.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prListMessage } from "../web/app/pr-flow-message.ts";

test("a missing gh gets a sentence that says what to install, not the raw spawn error", () => {
  const message = prListMessage("spawn gh ENOENT");
  assert.match(message, /GitHub CLI \(gh\) is not installed/);
  assert.doesNotMatch(message, /ENOENT/);
});

test("any other error is shown as it is", () => {
  assert.equal(prListMessage("gh: HTTP 401: Bad credentials"), "gh: HTTP 401: Bad credentials");
});
