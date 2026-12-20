// Grok Build runs Claude Code plugins' hooks unchanged, so a Grok session reaches temmo as `--host claude` and was
// recorded as a claude session (measured 2026-12-20: claude#2a4bb51962597e3f was grok-pager session a3d2d156, per
// ~/.grok/logs/unified.jsonl). Grok sets GROK_HOOK_EVENT on every hook it runs (docs/user-guide/10-hooks.md), which is
// the only thing that tells the two apart.
//
// Only the recorded harness changes. The call's reply must stay Claude-shaped, because Grok reads a Claude-format
// hook's reply through hookSpecificOutput.additionalContext and ignores the `additional_context` that --host cursor
// emits; switching the host outright would have silently stopped inbox delivery to every Grok session.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../lib/config.ts", import.meta.url), "utf8");
const HOOK = readFileSync(new URL("../lib/hook.mjs", import.meta.url), "utf8");

// The decision as written in lib/config.ts, so this test fails if the rule is dropped or widened.
const DECISION = /return host === "claude" && typeof env\.GROK_HOOK_EVENT === "string" && env\.GROK_HOOK_EVENT \? "cursor" : host;/;
const decide = (host, env) => (host === "claude" && typeof env.GROK_HOOK_EVENT === "string" && env.GROK_HOOK_EVENT ? "cursor" : host);

test("the recorded-harness rule is present and narrow", () => {
  assert.match(SOURCE, DECISION, "lib/config.ts must keep the Grok-to-cursor recording rule");
  assert.equal(decide("claude", { GROK_HOOK_EVENT: "session_start" }), "cursor", "a Grok call records as the cursor harness");
  assert.equal(decide("claude", {}), "claude", "a plain Claude call still records as claude");
  assert.equal(decide("claude", { GROK_HOOK_EVENT: "" }), "claude", "an empty GROK_HOOK_EVENT is not Grok");
  assert.equal(decide("codex", { GROK_HOOK_EVENT: "session_start" }), "codex", "the rule only touches a claude call");
});

test("the recording sites use the recorded harness, and the reply sites keep the call's host", () => {
  // Recording: the session record, its status posts, its name and its activity all name the harness temmo stores.
  for (const site of [
    "id: sessionId, cwd, harness: recorded, event:",
    'event: "hold", harness: recorded',
    'event: "stop", harness: recorded',
    "sessionName(recorded, msg, env)",
    "publishActivity(cfg, recorded, events)",
  ]) assert.ok(HOOK.includes(site), `records through the recorded harness: ${site}`);
  // Replies: the output shape is the harness the call arrived as, never the recorded name.
  assert.match(HOOK, /hookOutput\(host,/, "reply shape follows the calling harness");
  assert.doesNotMatch(HOOK, /hookOutput\(recorded,/, "a Grok reply must stay Claude-shaped");
});
