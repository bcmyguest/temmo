// Grok Build's question tool is `ask_user_question`, not Claude's `AskUserQuestion`, so temmo's PreToolUse matcher never
// fired for it and a Grok session asked in its own terminal instead of on the phone (measured 2026-12-20: its ACP sends
// a tool_call titled ask_user_question with rawInput {questions:[{question, options:[{label}]}]}).
//
// The payload shape is identical to Claude's, so the same phone round answers both. The reply temmo already sends is
// also the shape Grok applies: it ignores a matcher group's flat `updated_input` but applies the nested
// `hookSpecificOutput.updatedInput` as the whole tool input (docs/user-guide/10-hooks.md), which is what
// decideQuestion emits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { approvalRequest, cleanQuestions } from "../lib/approvals.ts";

const HOOK = readFileSync(new URL("../lib/hook.mjs", import.meta.url), "utf8");
const HOOKS = JSON.parse(readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8"));

// The payload Grok sent, measured over ACP on 2026-12-20.
const GROK_INPUT = { questions: [{ question: "Which colour do you prefer?", options: [{ label: "Blue" }, { label: "Green" }] }] };

test("the plugin's PreToolUse matcher fires for Grok's question tool", () => {
  const matchers = (HOOKS.hooks.PreToolUse ?? []).map((group) => group.matcher).filter(Boolean);
  assert.ok(matchers.some((m) => /AskUserQuestion/.test(m) && /ask_user_question/.test(m)),
    `a PreToolUse matcher covers both question tools; got ${JSON.stringify(matchers)}`);
});

test("the hook takes a Grok question on the same phone round as a Claude one", () => {
  assert.match(HOOK, /msg\.tool_name === "ask_user_question"/, "lib/hook.mjs recognises the Grok name");
  assert.match(HOOK, /msg\.tool_name === "AskUserQuestion"/, "the Claude name still works");
});

test("a Grok question payload parses with the Claude reader", () => {
  const questions = cleanQuestions(GROK_INPUT.questions);
  assert.ok(questions, "cleanQuestions accepts the Grok shape");
  assert.equal(questions[0].question, "Which colour do you prefer?");
  assert.deepEqual(questions[0].options.map((o) => o.label), ["Blue", "Green"]);
});

test("an approval request is built for the Grok tool name", () => {
  const req = approvalRequest("claude", "permissionrequest", { tool_name: "ask_user_question", tool_input: GROK_INPUT, tool_use_id: "t1" });
  assert.ok(req, "a question card is built");
  assert.equal(req.questions[0].question, "Which colour do you prefer?");
  assert.equal(req.summary, "Which colour do you prefer?");
});
