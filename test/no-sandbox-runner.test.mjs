// The runner without a usable sandbox, on a machine that never chose host runs: what still resumes and what stays refused.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const PLACES = { places: ["folder", "worktree", "openshell"] };
const defaultsFile = (ctx) => path.join(ctx.home, ".config", "temmo", "defaults.json");
const direct = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "claude", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });

test("a session that already runs on the host still wakes after an upgrade that refuses new ones", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  ctx.env.TEMMO_OPENSHELL_BIN = path.join(ctx.home, "no-openshell");
  const first = makeRunner(ctx, [createFakeAdapter({ harness: "claude", capabilities: PLACES })], { watch: true });
  await first.runner.boot();
  const { session, nativeId } = await first.runner.start({ project: "demo", harness: "claude", prompt: "first" });
  await until(() => first.runner.get(session).status === "idle", "idle");
  await first.runner.close(session);
  await until(() => first.runner.get(session).status === "ended", "ended");
  await first.runner.stop();
  // The hooks record a session as it ends; the restarted runner finds it there.
  await recordSession({ ...ctx.cfg, peer: "claude", session: sessionLabel(nativeId) }, { id: nativeId, cwd: ctx.root, harness: "claude", event: "stop" });
  rmSync(defaultsFile(ctx));

  const adapter = createFakeAdapter({ harness: "claude", capabilities: PLACES });
  const { runner } = makeRunner(ctx, [adapter]);
  await runner.boot();
  t.after(() => runner.stop());
  await assert.rejects(runner.start({ project: "demo", harness: "claude", prompt: "new" }), /OpenShell is not installed on this machine/);
  fake.inject("temmo-demo--to--claude", direct(sessionLabel(nativeId), "carry on"));
  await runner.pump();
  await until(() => adapter.calls.some((call) => call.op === "resume" && call.nativeId === nativeId), "resume");
  await until(() => runner.get(session).status === "ended", "the wake to finish");
  assert.equal(runner.get(session).place, "folder");
});

test("an agent's spawn is refused without OpenShell even where the operator allows host starts", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  writeFileSync(defaultsFile(ctx), JSON.stringify({ hostStarts: true }));
  ctx.env.TEMMO_OPENSHELL_BIN = path.join(ctx.home, "no-openshell");
  const { runner } = makeRunner(ctx, [createFakeAdapter({ harness: "cursor", capabilities: PLACES })]);
  await runner.boot();
  t.after(() => runner.stop());
  const parent = await runner.start({ project: "demo", harness: "cursor", prompt: "parent" });
  assert.equal(runner.get(parent.session).place, "folder");
  await assert.rejects(runner.start({ project: "demo", harness: "cursor", prompt: "child", place: "folder", managed: true, spawn: true, system: false, parent: parent.session }), (error) => error.status === 409 && /OpenShell/i.test(error.message));
});
