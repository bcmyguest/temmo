// The operator-message sidecar follows its session's registry entry: disposeSession and pruneRegistry remove the
// entry and the .operator-prompt stamp beside it together, and lastOperatorPromptAt — re-exported through the
// registry module — still reads both marks from their new home (lib/sessions/operator-prompt.ts).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { disposeSession, lastOperatorPromptAt, pruneRegistry } from "../lib/sessions/registry.ts";
import { noteOperatorMessage } from "../lib/sessions/operator-prompt.ts";
import { tempDir } from "./helpers/tmp.mjs";

// The registry labels a session by the sha256-derived label of its harness session id; the entry carries the raw
// id and the address carries the label (listSessions filters on the pair).
const RAW = "aabbccddeeff0011";
const SESSION = sessionLabel(RAW);

// A scratch state dir with the project's registry folder and an offline session entry: a pid that cannot run.
function setup(t) {
  const stateDir = tempDir(t, "temmo-operator-prompt-");
  const cfg = { stateDir, project: "demo", peer: "claude", peers: ["claude"], session: SESSION };
  const dir = join(stateDir, "demo", "registry");
  mkdirSync(dir, { recursive: true });
  const address = `claude#${SESSION}`;
  const entry = () => writeFileSync(join(dir, `${address}.json`), JSON.stringify({ id: address, sessionId: RAW, cwd: "/tmp", harness: "claude", pid: 2 ** 22 + 1, pidStart: "1" }));
  return { cfg, dir, address, entry };
}

test("disposeSession removes the registry entry and the operator-message stamp beside it", (t) => {
  const { cfg, dir, address, entry } = setup(t);
  entry();
  noteOperatorMessage(cfg, "claude", SESSION, 1234);
  disposeSession(cfg, address);
  assert.equal(existsSync(join(dir, `${address}.json`)), false);
  assert.equal(existsSync(join(dir, `${address}.operator-prompt`)), false, "the stamp goes with the entry");
});

test("pruneRegistry removes the stamp beside each old entry it drops", (t) => {
  const { cfg, dir, address, entry } = setup(t);
  entry();
  noteOperatorMessage(cfg, "claude", SESSION, 1234);
  assert.equal(pruneRegistry(cfg, { now: Date.now() }), 1);
  assert.equal(existsSync(join(dir, `${address}.json`)), false);
  assert.equal(existsSync(join(dir, `${address}.operator-prompt`)), false, "the stamp goes with the entry");
});

test("lastOperatorPromptAt reads the typed prompt and the sent-message stamp from their new home", (t) => {
  const { cfg, dir, address } = setup(t);
  const at = () => lastOperatorPromptAt(cfg);
  assert.equal(at(), 0, "no entry, no stamp");
  writeFileSync(join(dir, `${address}.json`), JSON.stringify({ id: address, sessionId: RAW, cwd: "/tmp", harness: "claude", lastOperatorPromptAt: 400 }));
  assert.equal(at(), 400, "the typed prompt counts");
  noteOperatorMessage(cfg, "claude", SESSION, 900);
  assert.equal(at(), 900, "the later sent message wins");
  noteOperatorMessage(cfg, "claude", SESSION, 50);
  assert.equal(at(), 400, "an older stamp does not move the mark back");
});
