// Who reaches the watch route and the approval answer with sign-in on, and how the server's own timer still reads the state.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { SESSION_COOKIE, createAuth, isOwnRequest, ownRequest, signSession } from "../web/server/auth.ts";
import { createHostedUi } from "../web/server/hosted.ts";
import { refusal } from "../web/server/thread-watch-api.ts";
import { snapshotFrom, startThreadWatchBoot } from "../web/server/thread-watch-boot.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "https://temmo-ui.example.test";
const ID = "a1b2c3d4e5f6";

function signIn(t) {
  const dir = tempDir(t, "temmo-watch-auth-");
  const stateDir = tempDir(t, "temmo-watch-auth-state-");
  const secretFile = join(dir, "client-secret");
  writeFileSync(secretFile, "shh\n");
  writeFileSync(join(dir, "github.json"), JSON.stringify({ clientId: "Iv1.test", clientSecretFile: secretFile, users: ["octocat"] }));
  const auth = createAuth({ dir, stateDir, origin: ORIGIN });
  const cookie = `${SESSION_COOKIE}=${signSession(readFileSync(join(stateDir, "auth", "secret")), { login: "octocat", name: "", exp: Math.floor(Date.now() / 1000) + 60 })}`;
  return { auth, cookie, stateDir };
}

async function server(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const signed = signIn(t);
  const cfg = loadConfig(peerEnv(fake, { peer: "operator" }));
  const ui = createUi({ cfg, allowedOrigin: ORIGIN, auth: signed.auth });
  t.after(() => ui.close());
  return { ...signed, ui, cfg, fake };
}

const watchRequest = cookie => new Request(`${ORIGIN}/api/thread-watch?project=demo`, { headers: cookie ? { cookie } : {} });

test("with sign-in on, an unsigned caller gets no watch and a signed one does", async (t) => {
  const { ui, cookie } = await server(t);
  assert.equal((await refusal(ui, watchRequest(""))).status, 401);
  assert.equal((await refusal(ui, watchRequest(`${SESSION_COOKIE}=forged.value`))).status, 401);
  assert.equal(await refusal(ui, watchRequest(cookie)), null);
});

test("an unsigned answer to an approval is refused and reaches no agent", async (t) => {
  const { ui, fake } = await server(t);
  const res = await ui.handle(new Request(`${ORIGIN}/api/approve`, {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ id: ID, decision: "allow" }),
  }), "approve");
  assert.equal(res.status, 401);
  assert.equal(fake.state.publishes.length, 0);
});

test("the timer reads the state with sign-in on; a request from outside does not", async (t) => {
  const { ui, cfg } = await server(t);
  const snapshot = await snapshotFrom(ui, cfg.project);
  assert.ok(Array.isArray(snapshot.agents));
  assert.equal(ui.events(new Request(`${ORIGIN}/api/events`)).status, 401);
  const own = ownRequest(`${ORIGIN}/api/events`);
  assert.equal(isOwnRequest(own), true);
  assert.equal(isOwnRequest(new Request(own)), false, "a copy is not the server's own request");
});

test("hosted mode refuses the route and starts no timer", async (t) => {
  const { auth, cookie, stateDir } = signIn(t);
  const ui = createHostedUi({ auth, projects: [], stateDir, origin: ORIGIN, createUi: () => assert.fail("no instance is needed") });
  t.after(() => ui.close());
  assert.equal((await refusal(ui, watchRequest(""))).status, 401);
  assert.equal((await refusal(ui, watchRequest(cookie))).status, 403);
  assert.equal(startThreadWatchBoot(ui, { interval: 1 })(), undefined);
});

test("a state frame split across two reads is read whole", async () => {
  const frame = `data: ${JSON.stringify({ type: "STATE_SNAPSHOT", snapshot: { agents: [], threads: [{ id: "t" }] } })}\n\n`;
  const chunks = [": hello\n\n" + frame.slice(0, 20), frame.slice(20, 50), frame.slice(50)];
  const body = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); } });
  assert.equal((await snapshotFrom({ events: async () => new Response(body) }, "demo")).threads[0].id, "t");
});
