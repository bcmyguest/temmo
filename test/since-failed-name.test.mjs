// Failed rows carry the name Home's list gives the session: the registry's name (the generated fallback when the
// agent never chose one) once a thread or task title is absent, and the address only when there is no name at all.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sinceRows } from "../web/server/since.ts";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const failed = (id, extra) => ({ id, online: false, offlineReason: "process exited", seenAt: NOW + 1000, ...extra });

test("a failed session without a thread or task title rows by the name Home gives it", () => {
  const project = { name: "demo", sessions: [failed("claude#95f4fe998ea35885", { name: "Fix the bus retry loop", generatedName: true })] };
  const rows = sinceRows([project], NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "failed");
  assert.equal(rows[0].title, "Fix the bus retry loop");
  assert.equal(rows[0].session, "claude#95f4fe998ea35885");
});

test("a failed session with no name at all keeps the address", () => {
  const project = { name: "demo", sessions: [failed("codex#1111111111111111")] };
  const rows = sinceRows([project], NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "codex#1111111111111111");
});
