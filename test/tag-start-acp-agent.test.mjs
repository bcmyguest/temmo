// An @<agent> tag for a configured ACP agent (lib/acp-agents.ts) starts a runner session, as @pi does: the agent has
// no CLI start argv. Its chat note says where the agent runs and with which approvals, also when the start is queued.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { acpAgentsFile } from "../lib/acp-agents.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";

// A git project with a runner socket and openshell on PATH, so the sandbox is offered and is the default place.
async function world(t, { extra = {}, defaults, reply = { status: 201, body: { status: "started", session: "gemini#52ac1bb835c92ab4" } } } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-acp-tag-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of ["gemini", "openshell"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const root = path.join(home, "project");
  mkdirSync(path.join(root, ".git"), { recursive: true });
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  writeFileSync(path.join(xdg, "temmo", "defaults.json"), JSON.stringify({ hostStarts: true, ...defaults }));
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude", XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x", TEMMO_RUNNER_SOCKET: socket, ...extra,
  };
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [{ name: "gemini", label: "Gemini CLI", command: "gemini" }, { name: "quiet", command: "gemini", asks: false }] }), { mode: 0o600 });
  const starts = [];
  const ui = createUi({ cfg: loadConfig(env), env, models: async () => ({ claude: ["opus"] }), runner: () => ({ start: async (input) => { starts.push(input); return reply; } }) });
  t.after(() => ui.close());
  const send = (body) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body }),
  }), "send").then((r) => r.json());
  return { send, starts };
}

test("an @gemini tag reaches the runner as a supervised folder start, and the note says where and how it runs", async (t) => {
  const { send, starts } = await world(t);
  const sent = await send("@gemini fix the flaky test");
  assert.equal(starts.length, 1, "the tag start reached the runner");
  assert.deepEqual({ harness: starts[0].harness, place: starts[0].place, prompt: starts[0].prompt, model: starts[0].model, permissionMode: starts[0].permissionMode },
    { harness: "gemini", place: "folder", prompt: "@gemini fix the flaky test", model: undefined, permissionMode: "supervised" });
  assert.match(sent.detail, /@gemini starting on this machine, not in the sandbox/);
  assert.match(sent.detail, /Gemini CLI/);
  assert.match(sent.detail, /in supervised mode/);
});

test("a queued tag start keeps the note", async (t) => {
  const { send } = await world(t, { reply: { status: 202, body: { status: "queued", detail: "waiting for a slot" } } });
  const sent = await send("@gemini fix the flaky test");
  assert.match(sent.detail, /queued: waiting for a slot/);
  assert.match(sent.detail, /on this machine, not in the sandbox/);
  assert.match(sent.detail, /in supervised mode/);
});

test("with full-access as the configured default and allowed on the host, the tag names it on the start and in the note", async (t) => {
  const { send, starts } = await world(t, { defaults: { permissionDefault: "full-access" }, extra: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  const sent = await send("@gemini fix the flaky test");
  assert.equal(starts[0].permissionMode, "full-access");
  assert.match(sent.detail, /in full-access mode/);
});

test("a tag for an agent that never asks starts in full-access where the host allows it, and is refused with the remedy where not", async (t) => {
  const allowed = await world(t, { extra: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  const sent = await allowed.send("@quiet fix the flaky test");
  assert.equal(allowed.starts[0].permissionMode, "full-access");
  assert.match(sent.detail, /in full-access mode/);

  const refused = await world(t);
  const answer = await refused.send("@quiet fix the flaky test");
  assert.equal(refused.starts.length, 0);
  assert.match(answer.detail, /TEMMO_ALLOW_HOST_AGENT=1/);
});
