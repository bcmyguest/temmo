// An approval card printed the tool name three times and said nothing about the call. Measured on the phone
// (2026-12-20): a reply_to_operator approval read "Permission · temmo-reply_to_operator: reply_to_operator" and then,
// as its summary, "temmo-reply_to_operator: reply_to_operator: temmo-reply_to_operator: reply_to_operator".
//
// The card already names the tool in its title, so the summary line is only worth showing when it adds something: the
// command, the path or the message body. summaryDetail strips the repeated prefixes and returns the rest.
import assert from "node:assert/strict";
import { test } from "node:test";
import { summaryDetail } from "../web/lib/a2ui.js";

test("a summary that only repeats the tool name adds no line", () => {
  assert.equal(summaryDetail({ tool: "temmo-reply_to_operator: reply_to_operator", summary: "temmo-reply_to_operator: reply_to_operator: temmo-reply_to_operator: reply_to_operator" }), "");
  assert.equal(summaryDetail({ tool: "temmo-send: send", summary: "temmo-send: send" }), "");
  assert.equal(summaryDetail({ tool: "Bash", summary: "Bash" }), "");
  assert.equal(summaryDetail({ tool: "Bash", summary: "" }), "");
  assert.equal(summaryDetail({ tool: "Bash" }), "");
});

test("a summary that carries the call's detail keeps it", () => {
  assert.equal(summaryDetail({ tool: "Bash", summary: 'Bash: {"command":"ls -1"}' }), '{"command":"ls -1"}');
  assert.equal(summaryDetail({ tool: "temmo-send: send", summary: "temmo-send: send: the reply body" }), "the reply body");
  assert.equal(summaryDetail({ tool: "Read", summary: "/src/app.tsx" }), "/src/app.tsx");
});

test("a summary with no tool to compare against is shown as it is", () => {
  assert.equal(summaryDetail({ summary: "the command it will run" }), "the command it will run");
  assert.equal(summaryDetail({}), "");
});
