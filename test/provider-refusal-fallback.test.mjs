// A provider's own content refusal, measured 2026-12-20: Cursor and Claude both returned "Request blocked ... blocked
// under the model provider's usage guidelines. Try a less sensitive prompt." The turn cannot succeed on that model, but
// it names no plan window, so before this the session retried the same refused prompt in a loop instead of failing over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLimit, isBlockingLimit, limitFromRunError, refusalFrom } from "../lib/limits.ts";

// The exact text the runner recorded for cursor#6ed2397d6983068c and claude#dedf39e717087548.
const BLOCKED = "Internal error\n-32603\n{\"details\":\"Request blocked We are unable to complete this request because it was blocked under the model provider's usage guidelines. Try a less sensitive prompt.\"}";

test("a Cursor provider refusal is a blocking limit, so the session fails over", () => {
  const limit = limitFromRunError("cursor", BLOCKED);
  assert.equal(limit?.harness, "cursor");
  assert.equal(limit?.window, null, "a refusal names no plan window");
  assert.equal(isBlockingLimit(limit), true);
  assert.equal(detectLimit("cursor", BLOCKED)?.kind, "limit");
});

test("a Claude provider refusal is a blocking limit too", () => {
  const limit = limitFromRunError("claude", `invalid_request: ${BLOCKED}`);
  assert.equal(limit?.harness, "claude");
  assert.equal(isBlockingLimit(limit), true);
});

test("an ordinary transport error is still not a limit", () => {
  assert.equal(limitFromRunError("cursor", "Internal error: connection reset by peer"), null);
  assert.equal(limitFromRunError("claude", "ECONNRESET"), null);
});

test("refusalFrom reads the measured wording and nothing else", () => {
  assert.equal(refusalFrom(BLOCKED), true);
  assert.equal(refusalFrom("Request was blocked"), true);
  assert.equal(refusalFrom("usage limit reached"), false);
});
