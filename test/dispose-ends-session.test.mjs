// Dispose ends a session the runner owns, then removes it: it stays off the list after a runner restart (docs/phone-ui.md).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { activityTopic, sessionLabel } from "../lib/config.ts";
import { sessionSandbox } from "../lib/session-box.ts";
import { readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup as setupCtx, until } from "./helpers/runner-ctx.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8797";

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setupCtx(fake);
  // Nothing below may write or delete outside this test's own folder.
  assert.ok(ctx.cfg.stateDir.startsWith(ctx.home + path.sep) && ctx.home.startsWith(tmpdir() + path.sep), ctx.cfg.stateDir);
  gitRepo(ctx.root);
  // The fake gateway's sandbox list, which the page server reads.
  const gateway = path.join(ctx.home, "openshell.json");
  ctx.env.FAKE_OPENSHELL_STATE = gateway;
  const sandboxes = (...names) => writeFileSync(gateway, JSON.stringify({ sandboxes: names.map((name) => ({ name, phase: "Ready", labels: {} })) }));
  sandboxes();
  return { ...ctx, fake, sandboxes };
}

// A page server over ctx whose runner calls go to close().
function openUi(t, ctx, close) {
  const ui = createUi({ cfg: ctx.cfg, env: ctx.env, runner: () => ({ close }) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  return {
    async dispose(target, extra = {}) {
      const answer = await ui.handle(new Request(`${base}/api/dispose`, {
        method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target, ...extra }),
      }), "dispose");
      return { status: answer.status, body: await answer.json() };
    },
    when: (check) => stateWhere(ui, "project=demo", (state) => state.agents && check(state), ctrl.signal),
  };
}

const overRunner = (runner) => async (address) => {
  try { return { status: 200, body: await runner.close(address) }; } catch (error) { return { status: error.status ?? 500, body: { error: error.message } }; }
};
const entry = (ctx, address) => path.join(ctx.cfg.stateDir, "demo", "registry", address + ".json");

// An offline session as its owned record and, unless `listed` is false, its registry entry.
function stored(ctx, fields = {}, { listed = true } = {}) {
  const nativeId = "stored-session", label = sessionLabel(nativeId), address = "codex#" + label;
  const record = { label, address, harness: "codex", nativeId, project: "demo", cwd: path.join(ctx.root, ".claude", "worktrees", "temmo-codex-1"), place: "folder",
    workflowId: "wf-stored", status: "idle", run: null, approvals: [], down: { at: 1, reason: "the harness exited" }, ...fields };
  mkdirSync(path.join(ctx.cfg.stateDir, "demo", "registry"), { recursive: true });
  mkdirSync(record.cwd, { recursive: true });
  writeOwned(ctx.cfg, record);
  if (listed) writeFileSync(entry(ctx, address), JSON.stringify({ id: address, sessionId: nativeId, cwd: record.cwd, harness: "codex", seenAt: Date.now() - 60_000 }));
  return { address, label, record };
}

test("a disposed session that had failed stays gone after the runner restarts", async (t) => {
  const ctx = await setup(t);
  const handles = [];
  const adapter = createFakeAdapter({ harness: "codex" });
  const open = adapter.open.bind(adapter);
  adapter.open = async (...args) => { const handle = await open(...args); handles.push(handle); return handle; };
  const first = makeRunner(ctx, [adapter]).runner;
  await first.boot();
  const { session: address } = await first.start({ project: "demo", harness: "codex", prompt: "hello", place: "folder" });
  await until(() => first.get(address).status === "idle", "first turn to finish");
  handles[0].crash("the harness exited");

  const ui = openUi(t, ctx, overRunner(first));
  // The bus keeps what the session said, which alone would list it again.
  ctx.fake.inject(activityTopic("demo"), JSON.stringify({ v: 1, kind: "activity", from: "codex", session: address.split("#")[1], harness: "codex", type: "prompt", input: "hello" }));
  await ui.when((state) => state.agents.some((agent) => agent.id === address));
  const answer = await ui.dispose(address);
  assert.deepEqual(answer, { status: 200, body: { status: "Disposed", detail: address } });
  assert.equal(readOwned(ctx.cfg, address.split("#")[1]).status, "ended");
  assert.equal(existsSync(entry(ctx, address)), false, "the close's last write came before the removal");
  await first.stop();

  const second = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]).runner;
  t.after(() => second.stop());
  await second.boot();
  await second.settle();
  assert.equal(existsSync(entry(ctx, address)), false, "the restarted runner does not list it");
  await openUi(t, ctx, overRunner(second)).when((state) => !state.agents.some((agent) => agent.id === address));
});

test("a session with only the runner's record can be disposed, without the runner holding it", async (t) => {
  const ctx = await setup(t);
  const { runner } = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]);
  t.after(() => runner.stop());
  await runner.boot();
  const { address, label } = stored(ctx, { status: "running", run: { id: "r1", startedAt: 1 } }, { listed: false });
  assert.equal((await openUi(t, ctx, overRunner(runner)).dispose(address)).status, 200);
  const owned = readOwned(ctx.cfg, label);
  assert.deepEqual([owned.status, owned.run, owned.down], ["ended", null, undefined]);
  assert.equal(existsSync(entry(ctx, address)), false);
});

test("dispose asks first only while the session's sandbox exists, and nothing ends before the answer", async (t) => {
  const ctx = await setup(t);
  const closed = [];
  const ui = openUi(t, ctx, async (address) => { closed.push(address); return { status: 200, body: { status: "ended" } }; });
  const { address, record } = stored(ctx, { place: "openshell" });
  ctx.sandboxes(sessionSandbox(record));
  const asked = await ui.dispose(address);
  assert.equal(asked.status, 200);
  assert.equal(asked.body.confirm.button, "End and remove");
  assert.match(asked.body.confirm.text, /brings .* back to this PC.*git ignores.*deleted/s);
  assert.deepEqual([closed, existsSync(entry(ctx, address))], [[], true]);
  assert.equal((await ui.dispose(address, { confirmed: true })).body.status, "Disposed");
  assert.deepEqual([closed, existsSync(entry(ctx, address))], [[address], false]);

  stored(ctx, { place: "openshell" });
  ctx.sandboxes("another-sandbox");
  assert.equal((await ui.dispose(address)).body.status, "Disposed", "a sandbox that is gone asks nothing");
});

test("the session stays listed when it runs, the runner is down, the close is not done, or work stayed behind", async (t) => {
  const ctx = await setup(t);
  let reply;
  const ui = openUi(t, ctx, async () => { if (!reply) throw new Error("connect ENOENT"); return { status: 200, body: reply }; });
  const { address, record } = stored(ctx, { place: "openshell" });
  ctx.sandboxes(sessionSandbox(record));
  const refused = async (status, words) => {
    const answer = await ui.dispose(address, { confirmed: true });
    assert.equal(answer.status, status);
    assert.match(answer.body.error, words);
    assert.ok(existsSync(entry(ctx, address)), "still listed");
  };
  await refused(503, /runner is not answering/);
  reply = { status: "closing" };
  await refused(409, /still ending/);
  reply = { status: "ended", kept: "It is in sandbox box, folder /sandbox/work/demo." };
  await refused(409, /did not reach this PC.*sandbox box, folder \/sandbox\/work\/demo/);
  stored(ctx, { status: "running", down: undefined, run: { id: "r1", startedAt: 1 } });
  await refused(409, /is running/);
});
