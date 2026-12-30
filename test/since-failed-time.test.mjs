// A failed row is dated by when the runner marked the session offline, so a restart that refreshes seenAt adds no row.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { sinceRows } from "../web/server/since.ts";

const MARK = Date.parse("2026-12-20T00:00:00Z");
const DOWN = Date.parse("2026-12-09T00:00:00Z");
const RESTART = Date.parse("2026-12-29T00:00:00Z");
const failed = (extra) => ({ id: "claude#95f4fe998ea35885", online: false, offlineReason: "the claude process exited", seenAt: RESTART, ...extra });

test("an old offline mark with a refreshed seen time adds no failed row", () => {
  const project = { name: "demo", sessions: [failed({ offlineAt: DOWN })] };
  assert.deepEqual(sinceRows([project], MARK), []);
});

test("a failure marked after the mark rows at the mark time, not at the seen time", () => {
  const project = { name: "demo", sessions: [failed({ offlineAt: MARK + 1000 })] };
  const rows = sinceRows([project], MARK);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "failed");
  assert.equal(rows[0].at, MARK + 1000);
});

test("a failure without offlineAt rows at its seen time", () => {
  const project = { name: "demo", sessions: [failed()] };
  const rows = sinceRows([project], MARK);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].at, RESTART);
});

function registry(t) {
  const stateDir = mkdtempSync(join(tmpdir(), "since-failed-time-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  mkdirSync(join(stateDir, "p", "registry"), { recursive: true });
  mkdirSync(join(stateDir, "p", "owned"), { recursive: true });
  const native = "owned-crashed";
  const label = sessionLabel(native);
  const id = `claude#${label}`;
  // The record a restart rewrote: seenAt is the restart, the owned record still holds the runner's mark.
  writeFileSync(join(stateDir, "p", "registry", `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/tmp", harness: "claude", event: "owned", seenAt: RESTART }));
  return { stateDir, label, id };
}

test("listSessions carries an owned record's down time as offlineAt", t => {
  const { stateDir, label, id } = registry(t);
  writeFileSync(join(stateDir, "p", "owned", `${label}.json`), JSON.stringify({ v: 1, label, status: "idle", updatedAt: RESTART, down: { reason: "the claude process exited", at: DOWN } }));
  const [session] = listSessions({ stateDir, project: "p", peers: [] }).filter(s => s.id === id);
  assert.equal(session.online, false);
  assert.equal(session.offlineReason, "the claude process exited");
  assert.equal(session.offlineAt, DOWN);
});

test("listSessions leaves offlineAt out when the owned record holds no down time", t => {
  const { stateDir, label, id } = registry(t);
  writeFileSync(join(stateDir, "p", "owned", `${label}.json`), JSON.stringify({ v: 1, label, status: "idle", updatedAt: RESTART }));
  const [session] = listSessions({ stateDir, project: "p", peers: [] }).filter(s => s.id === id);
  assert.equal("offlineAt" in session, false);
  assert.equal("offlineReason" in session, false);
});
