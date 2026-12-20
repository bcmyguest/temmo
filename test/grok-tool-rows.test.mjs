// Grok Build's own tool names, measured 2026-12-20 on the live bus (agent-host 2.0.25): a shell call arrives as
// run_terminal_command with a command plus a human description, a read as read_file with target_file, an edit as
// search_replace, and a shell result as {type:"Bash", output:<bytes>, output_for_prompt, exit_code}. Before this,
// the operator saw the raw JSON of a command in a json block and a byte-array dump instead of the output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { activityEvents } from "../lib/activity.ts";
import { inputBlocks, resultLanguage, summarize } from "../web/lib/activity-rows.js";

const CALL = JSON.stringify({ command: "ls -1 | head -3", description: "list the files" });
const RESULT = JSON.stringify({ type: "Bash", output: [104, 101, 108, 108, 111, 10], output_for_prompt: "hello\n", exit_code: 0 });

test("a Grok shell call shows its command as bash, with its description beside it", () => {
  assert.deepEqual(inputBlocks("run_terminal_command", CALL),
    [{ code: "ls -1 | head -3", language: "bash" }, { code: "{\n  \"description\": \"list the files\"\n}", language: "json" }]);
  assert.equal(summarize(CALL), "ls -1 | head -3");
  assert.equal(resultLanguage("run_terminal_command", CALL, RESULT), "bash");
});

test("a Grok shell result is its text, not the byte array", () => {
  const [result] = activityEvents("claude", "posttooluse", { tool_name: "run_terminal_command", tool_use_id: "c1", tool_input: CALL, tool_response: JSON.parse(RESULT) });
  assert.equal(result.output, "hello\n");
});

test("a Grok read names its target_file and a Grok edit its file", () => {
  assert.equal(summarize(JSON.stringify({ target_file: "/w/a.ts" })), "/w/a.ts");
  assert.equal(resultLanguage("read_file", JSON.stringify({ target_file: "/w/a.ts" }), "x"), "ts");
  assert.equal(summarize(JSON.stringify({ file_path: "/w/b.ts", old_string: "x", new_string: "y" })), "/w/b.ts");
});

test("a byte array that is not bytes is left as JSON", () => {
  const [result] = activityEvents("claude", "posttooluse", {
    tool_name: "run_terminal_command", tool_use_id: "c2", tool_response: { type: "Bash", output: ["not", "bytes"] },
  });
  assert.match(result.output, /"not"/);
});
