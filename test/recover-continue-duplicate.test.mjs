// A second Continue on a session whose continuation is still opening or already open is refused without reaching the
// runner: the runner's owned record of that session outlives this server's own memory, so a restart mid-start, or a
// last save that runs long enough for the page to be reloaded, cannot let a second click open another one.
// (web/server/recover.ts; the queue check alone only sees starts waiting on a limit.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { recoverSession } from "../web/server/recover.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { tempDir } from "./helpers/tmp.mjs";

const TARGET = "claude#00000000000000aa", NEXT = "claude#00000000000000bb", ELSEWHERE = "claude#00000000000000cc";
const failed = { v: 1, label: "00000000000000aa", address: TARGET, place: "openshell", project: "demo", harness: "claude", model: "claude-opus-5-5", status: "idle", lastReport: { outcome: "error", text: "" }, saved: { commits: 1, files: 1, names: ["a.ts"], at: 5 } };
const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };

test("Continue is refused while the session that continues it is still opening or open, and free once it ended", async (t) => {
  const home = tempDir(t, "temmo-recover-dup-");
  const env = { HOME: home, TEMMO_STATE_DIR: join(home, "state") };
  const cfg = { stateDir: env.TEMMO_STATE_DIR, project: "demo", peer: "claude", peers: [] };
  const starts = [];
  const runner = () => ({ queuedStarts: async () => ({ status: 200, body: { starts: [] } }), start: async (input) => { starts.push(input); return { status: 201, body: { session: NEXT } }; } });
  const call = () => recoverSession("continue", { target: TARGET, record: failed, env, runner, reject });
  const own = (extra) => writeOwned(cfg, { label: NEXT.split("#")[1], address: NEXT, nativeId: NEXT, harness: "claude", project: "demo", cwd: "/tmp", run: null, approvals: [], ...extra });

  // Nothing continues the target yet: Continue starts one.
  assert.deepEqual(await call(), [201, { session: NEXT }]);
  assert.deepEqual(starts[0], { project: "demo", harness: "claude", prompt: "Continue this work from where it stopped.", place: "openshell", continue: TARGET, system: false, model: "claude-opus-5-5" });

  // The runner is opening it: the record exists while this server remembers nothing (a restart mid-start leaves the
  // page here), so the refusal must come from the record, not from memory of the first click.
  own({ continues: TARGET, status: "starting" });
  await assert.rejects(call(), { status: 409, message: /already/ });
  assert.equal(starts.length, 1, "the refused Continue started no second session");

  // It opened and works; the failed session still shows its notice, so a click must not open a second one.
  own({ continues: TARGET, status: "idle" });
  await assert.rejects(call(), { status: 409 });
  assert.equal(starts.length, 1);

  // A record continuing another session holds nothing back.
  own({ continues: ELSEWHERE, status: "starting" });
  assert.deepEqual(await call(), [201, { session: NEXT }]);
  assert.equal(starts.length, 2);

  // The continuation ended (a failed one): trying again is allowed.
  own({ continues: TARGET, status: "ended" });
  assert.deepEqual(await call(), [201, { session: NEXT }]);
  assert.equal(starts.length, 3);
});
