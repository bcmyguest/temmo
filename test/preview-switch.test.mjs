// Switching between two previews the operator allowed: one runs at a time, and only the operator's own press brings back the one the other closed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { hostSockets } from "../lib/previews.ts";
import { isRunning, processStart } from "../lib/process.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { previewsUi } from "../web/server/previews.ts";
import { sessionProcess } from "./helpers/preview-session.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const A = "a".repeat(12), B = "b".repeat(12);

async function twoPreviews(t) {
  let previews;
  // Hooks run in this order: stopping saves the records, so it goes before the folders are removed.
  t.after(() => previews?.stop());
  const stateDir = tempDir(t, "temmo-switch-state-");
  const config = tempDir(t, "temmo-switch-config-");
  mkdirSync(join(config, "temmo"), { recursive: true });
  const setting = (on) => writeFileSync(join(config, "temmo", "defaults.json"), JSON.stringify({ previews: on }));
  setting(true);
  const cfg = { stateDir, project: "demo", peer: "claude", peers: ["claude"] };
  const clock = { now: Date.now() };
  previews = previewsUi({ env: { XDG_CONFIG_HOME: config, HOME: config }, hosted: false, now: () => clock.now, broadcast() {}, uiOrigin: "", projects: () => [cfg], hidden: () => new Set(), address: () => "127.0.0.1" });
  const addresses = [];
  const open = async (id) => {
    const proc = await sessionProcess(t);
    const start = processStart(proc.pid);
    const native = "switch-" + id;
    const label = sessionLabel(native);
    await recordSession({ ...cfg, session: label }, { id: native, cwd: process.cwd(), harness: "claude", event: "SessionStart", proc: { pid: proc.pid, start } });
    addresses.push("claude#" + label);
    clock.now += 1000;
    assert.deepEqual(await previews.answer(cfg, { id, session: "claude#" + label, port: proc.port, reason: "the page", by: "op" }, "allow"), { opened: true });
    return { ...proc, proc: { pid: proc.pid, start } };
  };
  const procs = { [A]: await open(A), [B]: await open(B) };
  const states = () => Object.fromEntries(previews.snapshot(cfg, addresses).previews.map((item) => [item.id, item.status]));
  return { previews, clock, setting, procs, states, cfg, addresses };
}

test("a switch opens the preview the other one closed, for a new hour, and closes the running one", async (t) => {
  const { previews, clock, procs, states, cfg, addresses } = await twoPreviews(t);
  assert.deepEqual(states(), { [A]: "closed", [B]: "open" });
  const oldTicket = previews.link(B).headers.get("location");
  clock.now += 30 * 60_000;
  const shown = await previews.reopen(A);
  assert.deepEqual([shown.status, shown.why, shown.expiresAt - clock.now], ["open", undefined, 60 * 60_000]);
  assert.equal("server" in shown, false, "the server's own fields stay there");
  assert.deepEqual(states(), { [A]: "open", [B]: "closed" });
  assert.equal(previews.snapshot(cfg, addresses).previews[0].id, A, "the running one is the newest");
  await assert.rejects(fetch(oldTicket), "the other gateway is gone");
  const entry = await fetch(previews.link(A).headers.get("location"), { redirect: "manual" });
  const page = await fetch(new URL("/", entry.url), { headers: { cookie: entry.headers.getSetCookie()[0].split(";")[0] } });
  assert.equal((await page.json()).headers.host, "localhost:" + procs[A].port);
  await previews.reopen(B);
  assert.deepEqual(states(), { [A]: "closed", [B]: "open" }, "and back again");
});

test("a second press while one opens is refused, and pressing the running one keeps it", async (t) => {
  const { previews, states } = await twoPreviews(t);
  const [first, second] = await Promise.allSettled([previews.reopen(A), previews.reopen(A)]);
  assert.equal(first.status, "fulfilled");
  assert.match(second.reason.message, /opening already/);
  await previews.reopen(A);
  assert.deepEqual(states(), { [A]: "open", [B]: "closed" });
});

test("a failed switch leaves the running preview open and can be tried again", async (t) => {
  const { previews, procs, setting, states } = await twoPreviews(t);
  procs[A].stop();
  await until(() => !hostSockets(procs[A].port) && !isRunning(procs[A].proc), "the dev server to end");
  await assert.rejects(previews.reopen(A), { status: 409 });
  await assert.rejects(previews.reopen(A), (error) => error.status === 409 && !/for good/.test(error.message));
  assert.deepEqual(states(), { [A]: "closed", [B]: "open" });
  setting(false);
  await assert.rejects(previews.reopen(A), { status: 403, message: "Previews are off. Turn them on in Settings." });
});

test("a preview that closed for another reason, was denied or is unknown does not come back", async (t) => {
  const { previews, clock, procs, cfg, addresses } = await twoPreviews(t);
  previews.close(B, "You closed it");
  await assert.rejects(previews.reopen(B), { status: 409, message: "This preview closed for good. Ask the agent for a new one." });
  const denied = "c".repeat(12);
  await previews.answer(cfg, { id: denied, session: addresses[0], port: procs[A].port, reason: "x", by: "op" }, "deny");
  await assert.rejects(previews.reopen(denied), { status: 409 });
  await assert.rejects(previews.reopen("d".repeat(12)), { status: 404 });
  await previews.reopen(A);
  clock.now += 61 * 60_000;
  previews.sweep();
  await assert.rejects(previews.reopen(A), { status: 409 });
});
