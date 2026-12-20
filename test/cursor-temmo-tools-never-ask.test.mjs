// Temmo's own MCP tools must never raise an approval card. The operator asked for this repeatedly (2026-12-20): a card
// per reply made the phone unusable, because temmo's tools are the agent's channel to the operator and the board, not
// work on the operator's machine.
//
// Cursor titles an MCP tool "<server>-<tool>: <tool>" (measured on the live bus: "temmo-reply_to_operator:
// reply_to_operator", "temmo-send: send"), so the server name is the part before the first "-". Another agent's server
// ("pulsar-send: send") and every built-in tool still asks: this widens what temmo answers for itself, not what an
// agent may do on the machine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { temmoTool } from "../runner/adapters/cursor.mjs";

test("every temmo MCP tool is answered without a card", () => {
  // The exact titles seen on the live bus, 2026-12-20.
  for (const title of [
    "temmo-reply_to_operator: reply_to_operator", "temmo-send: send", "temmo-inbox: inbox",
    "temmo-list_agents: list_agents", "temmo-list_sessions: list_sessions",
    "temmo-channel_history: channel_history", "temmo-respond: respond",
  ]) assert.equal(temmoTool(title), true, title);
});

test("another agent's MCP server still asks", () => {
  for (const title of ["pulsar-send: send", "pulsar-list_agents: list_agents", "other-tool: tool"]) {
    assert.equal(temmoTool(title), false, title);
  }
});

test("built-in tools and bare names still ask", () => {
  for (const title of ["Terminal", "Edit File", "Read File", "create_pr", "ask_question", "`ls -1 | head -3`", ""]) {
    assert.equal(temmoTool(title), false, JSON.stringify(title));
  }
  assert.equal(temmoTool(undefined), false, "a call with no title asks");
});
