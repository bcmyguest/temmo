import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { recordSession, writeOwned } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const self = () => {
  const text = readFileSync("/proc/self/stat", "utf8");
  return { pid: process.pid, start: text.slice(text.lastIndexOf(")") + 2).split(" ")[19] };
};

// One scratch machine: a fake bus, a state dir and a HOME, with the operator's env for createUi.
async function machine(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-since-state-");
  const home = tempDir(t, "temmo-since-home-");
  const envFor = peer => peerEnv(fake, { peer, stateDir, HOME: home, TEMMO_PROJECT: "demo", TEMMO_PEERS: "claude,codex" });
  return { stateDir, home, envFor, env: envFor("operator") };
}

const seenFile = stateDir => path.join(stateDir, "home-seen.json");

// A session the registry holds offline with the runner's reason: Home's card rows it as failed.
async function failSession(m, id) {
  const cfg = { ...loadConfig(m.envFor("claude")), session: sessionLabel(id) };
  await recordSession(cfg, { id, cwd: m.home, harness: "claude", event: "SessionStart", proc: self() });
  writeOwned(cfg, { label: cfg.session, status: "running", address: `claude#${cfg.session}`, down: { reason: "process exited" } });
  return `claude#${cfg.session}`;
}

const openUi = (t, m) => {
  const ui = createUi({ projects: [loadConfig(m.env)], env: m.env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  return { ui, ctrl };
};

const markSeen = (ui, project) => ui.handle(new Request(`${base}/api/home-seen`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project }),
}), "home-seen");

test("a first visit to Home starts at now and shows no card", async t => {
  const m = await machine(t);
  const { ui, ctrl } = openUi(t, m);
  const data = await stateWhere(ui, "view=home", d => d.view?.scope === "home", ctrl.signal);
  assert.equal(data.since, undefined, "the first visit rows nothing");
  assert.ok(existsSync(seenFile(m.stateDir)), "the first visit stores the operator's mark time");
  const seen = JSON.parse(readFileSync(seenFile(m.stateDir), "utf8"));
  assert.ok(seen.operator > 0, "the operator starts at now");
});

test("a session view leaves no home-seen.json; the Home view writes it", async t => {
  const m = await machine(t);
  const { ui, ctrl } = openUi(t, m);
  await stateWhere(ui, "view=sessions", d => d.view?.scope === "sessions", ctrl.signal);
  assert.ok(!existsSync(seenFile(m.stateDir)), "a session view reads and stores no mark");
  await stateWhere(ui, "view=home", d => d.view?.scope === "home", ctrl.signal);
  assert.ok(existsSync(seenFile(m.stateDir)), "the Home view stores the first-visit mark");
});

test("a failed session rows on Home, and Mark seen clears it for every browser", async t => {
  const m = await machine(t);
  const a = openUi(t, m);
  await stateWhere(a.ui, "view=home", d => d.view?.scope === "home", a.ctrl.signal);
  const address = await failSession(m, "44444444-0000-4000-8000-000000000001");
  const marked = JSON.parse(readFileSync(seenFile(m.stateDir), "utf8")).operator;

  // The card appears on the first browser's stream, named by the registry's name for the session (the generated
  // name Home's list shows), not the bare address.
  const first = await stateWhere(a.ui, "view=home", d => d.since?.rows?.length === 1, a.ctrl.signal);
  assert.equal(first.since.at, marked, "the card rows from the stored mark");
  const named = first.agents?.find(agent => agent.id === address)?.name;
  assert.ok(named && named !== address, "the registry holds a name for the session");
  assert.deepEqual(first.since.rows[0], { kind: "failed", title: named, project: "demo", at: first.since.rows[0].at, session: address });
  assert.ok(first.since.rows[0].at > marked);
  assert.equal(first.since.more, 0);

  // A second browser on the same machine reads the same card.
  const b = openUi(t, m);
  await stateWhere(a.ui, "view=home", d => d.view?.scope === "home", a.ctrl.signal);
  const second = await stateWhere(b.ui, "view=home", d => d.since?.rows?.length === 1, b.ctrl.signal);
  assert.equal(second.since.rows[0].session, address);

  // Mark seen on one browser moves the stored time; both streams then drop the card.
  const res = await markSeen(a.ui, "demo");
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { status: "Marked seen" });
  const markedAt = JSON.parse(readFileSync(seenFile(m.stateDir), "utf8")).operator;
  assert.ok(markedAt >= marked);
  await stateWhere(a.ui, "view=home", d => !d.since, a.ctrl.signal);
  await stateWhere(b.ui, "view=home", d => !d.since, b.ctrl.signal);

  // The next failure after the mark rows again, on its own.
  const next = await failSession(m, "44444444-0000-4000-8000-000000000002");
  const again = await stateWhere(b.ui, "view=home", d => d.since?.rows?.length === 1, b.ctrl.signal);
  assert.equal(again.since.rows[0].session, next);
  assert.ok(again.since.rows[0].at >= markedAt);
});
