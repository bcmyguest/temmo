// Keeping one attempt on the server: stored once, the thread follows it, the others close and their branches stay.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { attemptViews, readComparison, writeComparison } from "../lib/comparison.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { keepAttempt } from "../web/server/compare-keep.ts";
import { tempDir } from "./helpers/tmp.mjs";

const THREAD = "th_00000000000000ee";
const address = (n) => "claude#" + String(n || 9).repeat(16);

function world(t, { refuse = () => null, phases = ["success", "success"] } = {}) {
  const dir = tempDir(t, "temmo-compare-keep-");
  const cfg = { stateDir: join(dir, "state"), project: "p" };
  const own = (n, fields) => writeOwned(cfg, { v: 1, address: address(n), peer: "claude", harness: "claude", label: String(n || 9).repeat(16), session: String(n || 9).repeat(16), project: "p", cwd: dir, attempt: { of: THREAD, n }, place: "openshell", status: "idle", approvals: [], ...fields });
  phases.forEach((outcome, index) => own(index + 1, { lastReport: { outcome, text: "" } }));
  const attempts = phases.map((_outcome, index) => ({ n: index + 1, harness: "claude", name: "Claude " + (index + 1), branch: "compare/00000000-" + (index + 1), state: "started" }));
  writeComparison(cfg, { v: 1, thread: THREAD, project: "p", prompt: "x", base: "0".repeat(40), from: "main", createdAt: 1, attempts });
  const events = [];
  const runner = () => ({ close: async (session) => {
    events.push(["close", session]);
    const refused = refuse(session);
    if (refused) return refused;
    own(Number(session.at(-1)) % 9, { status: "ended", lastReport: { outcome: "success", text: "" } });
    return { status: 200, body: {} };
  } });
  const project = { cfg, threads: { client: { update: async (thread, fields) => { events.push(["update", thread, fields]); } } } };
  const stored = () => readComparison(cfg, THREAD);
  const keep = (n) => { const now = stored(); return keepAttempt(project, { ...now, attempts: attemptViews(cfg, now, false, 5), stopped: true }, n, { env: {}, now: () => 5, runner }); };
  return { cfg, own, events, stored, keep };
}

test("the thread follows the kept one before the others close, and the choice stands", async (t) => {
  const { events, stored, keep } = world(t);
  await keep(2);
  assert.deepEqual(events, [["update", THREAD, { leadSession: address(2) }], ["close", address(1)]]);
  assert.deepEqual(stored().kept, { n: 2, at: 5, failed: [] });
  assert.deepEqual(stored().attempts.map((row) => row.branch), ["compare/00000000-1", "compare/00000000-2"]);
  for (const n of [1, 2]) await assert.rejects(keep(n), { status: 409, message: "You already kept Claude 2" });
  assert.equal(events.length, 2, "nothing closed again");
});

test("two taps at once keep one", async (t) => {
  const { events, stored, keep } = world(t);
  const [first, second] = await Promise.allSettled([keep(1), keep(2)]);
  assert.deepEqual([first.status, second.status], ["fulfilled", "rejected"]);
  assert.equal(stored().kept.n, 1);
  assert.deepEqual(events.filter(([kind]) => kind === "close"), [["close", address(2)]]);
});

test("a refused close is stored with its reason, and keeping the same one again closes it", async (t) => {
  let down = true;
  const { stored, keep } = world(t, { refuse: () => (down ? { status: 500, body: { error: "No answer" } } : null) });
  await keep(1);
  assert.deepEqual(stored().kept.failed, [{ n: 2, reason: "No answer" }]);
  await assert.rejects(keep(2), { status: 409 });
  down = false;
  await keep(1);
  assert.deepEqual(stored().kept.failed, []);
});

test("only a finished attempt of this comparison can be kept", async (t) => {
  const { events, stored, keep } = world(t, { phases: ["success", "error"] });
  await assert.rejects(keep(2), { status: 409, message: /did not finish/ });
  for (const n of [0, 3, "1", undefined]) await assert.rejects(keep(n), { status: 400 });
  assert.equal(stored().kept, undefined);
  assert.deepEqual(events, []);
});

test("a review that still runs ends with the choice, and its session closes", async (t) => {
  const { cfg, own, events, stored, keep } = world(t);
  own(0, { status: "running" });
  writeComparison(cfg, { ...stored(), review: { state: "running", at: 1, order: [1, 2], commits: [], past: [], session: address(0) } });
  await keep(1);
  assert.deepEqual(events.slice(1).map(([, session]) => session).sort(), [address(0), address(2)].sort());
  assert.deepEqual([stored().review.state, stored().review.reason], ["done", "You kept Claude 1 before the reviewer answered"]);
});
