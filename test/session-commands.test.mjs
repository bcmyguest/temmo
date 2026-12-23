// A runner-owned session runs its own slash commands: raw, one per turn, and only names the session lists.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { listOwned, writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { commandFor, matchCommands, ownCommands } from "../web/lib/slash-commands.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const LISTED = [{ name: "usage", description: "Show usage" }, { name: "temmo:land", description: "Land a branch", argumentHint: "<pr>" }, { name: "clear" }];

async function owned(t, options = { commands: LISTED }) {
  const fake = await startFakeNtfy();
  const adapter = createFakeAdapter({ harness: "claude", ...options });
  const { runner } = makeRunner(setup(fake), [adapter]);
  await runner.boot();
  t.after(async () => { await runner.stop(); await fake.close(); });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "first" });
  await until(() => runner.get(session).status === "idle", "idle");
  return { runner, session, texts: () => adapter.calls.filter(call => call.op === "send").map(call => call.text) };
}

test("a listed command reaches the harness as the whole message", async (t) => {
  const { runner, session, texts } = await owned(t);
  assert.deepEqual(await runner.sessionCommands(session), LISTED);
  assert.deepEqual(await runner.runCommand(session, { name: "usage" }), { status: "succeeded", detail: "Sent /usage." });
  await until(() => texts().includes("/usage"), "the command");
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.runCommand(session, { name: "temmo:land", args: " 525 " });
  await until(() => texts().includes("/temmo:land 525"), "the arguments");
});

test("commands queued behind a turn run alone and in order", async (t) => {
  const { runner, session, texts } = await owned(t);
  await runner.send(session, { text: "hang here" });
  await until(() => runner.get(session).status === "running" && texts().length === 2, "running");
  await runner.send(session, { text: "one" });
  await runner.send(session, { text: "two" });
  assert.match((await runner.runCommand(session, { name: "usage" })).detail, /when this turn ends/);
  await runner.send(session, { text: "three" });
  await runner.interrupt(session);
  await until(() => texts().length === 5, "every queued turn");
  assert.deepEqual(texts().slice(2), ["one\n\ntwo", "/usage", "three"]);
});

test("a close runs nothing that waited behind a command", async (t) => {
  const { runner, session, texts } = await owned(t);
  await runner.send(session, { text: "hang one" });
  await until(() => runner.get(session).status === "running" && texts().length === 2, "running");
  await runner.runCommand(session, { name: "usage", args: "hang" });
  await runner.send(session, { text: "after" });
  await runner.runCommand(session, { name: "usage" });
  await runner.interrupt(session);
  await until(() => texts().length === 3 && runner.get(session).status === "running", "the command running");
  assert.equal((await runner.close(session)).status, "ended");
  assert.deepEqual(texts().slice(2), ["/usage hang"]);
});

test("a close queued before a runner restart runs nothing that waited behind a command", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const boot = async (slow = false) => {
    const adapter = createFakeAdapter({ harness: "claude", commands: LISTED });
    const open = adapter.open.bind(adapter);
    adapter.open = async (...args) => {
      const handle = await open(...args);
      const interrupt = handle.interrupt.bind(handle);
      handle.interrupt = async () => (slow && adapter.slow ? undefined : interrupt());
      return handle;
    };
    const { runner } = makeRunner(ctx, [adapter]);
    await runner.boot();
    return { runner, adapter, texts: () => adapter.calls.filter(call => call.op === "send").map(call => call.text) };
  };
  const first = await boot(true);
  const { session } = await first.runner.start({ project: "demo", harness: "claude", prompt: "first" });
  await until(() => first.runner.get(session).status === "idle", "idle");
  await first.runner.send(session, { text: "hang one" });
  await until(() => first.runner.get(session).status === "running" && first.texts().length === 2, "running");
  await first.runner.runCommand(session, { name: "usage", args: "hang" });
  await first.runner.send(session, { text: "after" });
  await first.runner.interrupt(session);
  await until(() => first.texts().length === 3 && first.runner.get(session).status === "running", "the command running");
  first.adapter.slow = true;
  const closing = first.runner.close(session).catch(() => {});
  await until(() => listOwned(ctx.cfg).some(record => record.closing), "the close queued and recorded");
  await first.runner.stop();
  await closing;
  const second = await boot();
  t.after(() => second.runner.stop());
  await until(() => second.runner.get(session).status === "ended", "ended", 8000);
  assert.deepEqual(second.texts(), []);
});

test("commands that change what temmo manages are neither listed nor run", async (t) => {
  const { runner, session } = await owned(t, { commands: [{ name: "usage" }, { name: "config" }, { name: "mcp" }] });
  assert.deepEqual(await runner.sessionCommands(session), [{ name: "usage" }]);
  await assert.rejects(runner.runCommand(session, { name: "config" }), /temmo manages/);
});

test("an unlisted name, a command with its own control and a harness without commands are refused", async (t) => {
  const { runner, session, texts } = await owned(t);
  await assert.rejects(runner.runCommand(session, { name: "nosuch" }), /no \/nosuch command/);
  await assert.rejects(runner.runCommand(session, { name: "clear" }), /its own control/);
  assert.equal(texts().length, 1);
  const plain = await owned(t, {});
  assert.deepEqual(await plain.runner.sessionCommands(plain.session), []);
  await assert.rejects(plain.runner.runCommand(plain.session, { name: "usage" }), /takes no slash commands/);
});

test("the picker lists the session's own commands after temmo's, and typing one makes it a command", () => {
  const own = ownCommands([...LISTED, { name: "Bad Name" }]);
  assert.deepEqual(own, [{ name: "usage", summary: "Show usage" }, { name: "temmo:land", summary: "Land a branch", args: "<pr>" }]);
  assert.deepEqual(matchCommands("claude", "land", own).map(command => [command.name, command.status]), [["temmo:land", "supported"]]);
  assert.equal(matchCommands("claude", "", own).at(-1).name, "temmo:land");
  assert.deepEqual(commandFor("/usage", new Set(), own), { name: "usage", args: "" });
  assert.equal(commandFor("/home/x is broken", new Set(), own), null);
});

test("the UI runs a listed command only on a session the runner holds", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator", TEMMO_PEERS: "operator,claude" }));
  const calls = [];
  const ui = createUi({ cfg, runner: () => ({
    async sessionCommands() { return { status: 200, body: { commands: LISTED } }; },
    async runCommand(target, name, args) { calls.push([target, name, args]); return name === "usage" ? { status: 202, body: { status: "succeeded", detail: "Sent /usage." } } : { status: 404, body: { error: "This session has no /nosuch command" } }; },
  }) });
  t.after(() => ui.close());
  const sessionId = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61";
  const label = sessionLabel(sessionId);
  const id = "claude#" + label;
  writeState(join(cfg.stateDir, cfg.project, "registry", id + ".json"), { id, sessionId, cwd: "/tmp", harness: "claude", seenAt: Date.now() });
  const base = "http://127.0.0.1:8795";
  const post = async (action, body) => (await ui.handle(new Request(`${base}/api/${action}`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: id, ...body }),
  }), action)).json();
  assert.deepEqual(await post("commands", {}), { commands: [] }, "a terminal session");
  assert.equal((await post("command", { command: "/usage" })).status, "unsupported");
  writeOwned(cfg, { label, address: id, harness: "claude", status: "idle", permissionMode: "auto" });
  assert.deepEqual((await post("commands", {})).commands.map(command => command.name), ["usage", "temmo:land"]);
  assert.deepEqual(await post("command", { command: "/usage" }), { status: "succeeded", detail: "Sent /usage." });
  assert.deepEqual(await post("command", { command: "/nosuch" }), { status: "failed", detail: "This session has no /nosuch command" });
  assert.equal((await post("command", { command: "/clear" })).status, "unsupported");
  assert.deepEqual(calls, [[id, "usage", ""], [id, "nosuch", ""]]);
});
