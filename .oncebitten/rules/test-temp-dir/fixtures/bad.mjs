import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { listSessions, SHARED_PROCESS_IDLE_MS } from "../lib/sessions/registry.ts";

// The runner stands in as process.ppid; this test process plays a harness process the runner started.
const RUNNER = { pid: process.ppid, pidStart: processStart(process.ppid) };
const HARNESS = { pid: process.pid, pidStart: processStart(process.pid) };
const QUIET = SHARED_PROCESS_IDLE_MS + 60_000;

function registry(t) {
  const stateDir = mkdtempSync(join(tmpdir(), "aic-owned-offline-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  mkdirSync(join(stateDir, "p", "registry"), { recursive: true });
  mkdirSync(join(stateDir, "p", "owned"), { recursive: true });
  const write = (native, event, proc, extra = {}) => {
    const id = `claude#${sessionLabel(native)}`;
    writeFileSync(join(stateDir, "p", "registry", `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/tmp", harness: "claude", event, seenAt: Date.now(), ...proc, ...extra }));
    return id;
  };
  const owned = (native, status, updatedAt = Date.now()) => {
    const label = sessionLabel(native);
    writeFileSync(join(stateDir, "p", "owned", `${label}.json`), JSON.stringify({ v: 1, label, status, updatedAt }));
  };
  const online = () => Object.fromEntries(listSessions({ stateDir, project: "p", peers: [] }).map((s) => [s.id, s.online]));
  return { write, owned, online };
}
