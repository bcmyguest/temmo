// GET /api/pr-flow lists PRs with their gate; POST /api/pr-land lands only through the forge gate. Both need sign-in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { LandRefused } from "../lib/land.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const origin = "https://ui.example.test";
const SHA = "c".repeat(40);
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };

function request(path, method, login, body, { sameOrigin = true } = {}) {
  return new Request(origin + path, {
    method,
    headers: { ...(login ? { "x-test-login": login } : {}), ...(sameOrigin ? { origin } : {}), "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function setup(t, { flow, diff, landed } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const cfg = loadConfig(env);
  const calls = { lands: [] };
  const prFlow = {
    flow: flow ?? (async () => ({ prs: [{ number: 7, title: "Phone", branch: "team/x", headSha: SHA, task: null, approved: false, checks: "success", gate: { merge: false, reason: "the PR head is not approved" } }] })),
    diff: diff ?? (async () => ({ files: [{ path: "a.ts", added: 1, removed: 0, folded: false, patch: "+x" }] })),
    approveAndLand: landed ?? (async (number, headSha) => { calls.lands.push([number, headSha]); return { action: "auto-merge", detail: "queued" }; }),
  };
  const ui = createUi({ cfg, allowedOrigin: origin, env, auth, prFlow });
  t.after(() => ui.close());
  return { ui, calls, env };
}

test("GET /api/pr-flow without sign-in is refused", async (t) => {
  const { ui } = await setup(t);
  assert.equal((await ui.prFlow(request("/api/pr-flow", "GET", null))).status, 401);
});

test("GET /api/pr-flow returns the rows and whether the flag is on", async (t) => {
  const { ui, env } = await setup(t);
  const response = await ui.prFlow(request("/api/pr-flow", "GET", "alice"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.prs[0].number, 7);
  assert.equal(body.enabled, env.TEMMO_FORGE_AUTO_MERGE === "1");
});

test("GET /api/pr-flow/diff returns the files of one PR and refuses a missing number", async (t) => {
  const { ui } = await setup(t);
  const ok = await ui.prDiff(request("/api/pr-flow/diff?number=7", "GET", "alice"));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).files[0].path, "a.ts");
  const bad = await ui.prDiff(request("/api/pr-flow/diff", "GET", "alice"));
  assert.equal(bad.status, 400);
});

test("POST /api/pr-land without sign-in merges nothing", async (t) => {
  const { ui, calls } = await setup(t);
  const response = await ui.handle(request("/api/pr-land", "POST", null, { number: 7, headSha: SHA }), "pr-land");
  assert.equal(response.status, 401);
  assert.deepEqual(calls.lands, []);
});

test("POST /api/pr-land from another origin is refused", async (t) => {
  const { ui, calls } = await setup(t);
  const response = await ui.handle(request("/api/pr-land", "POST", "alice", { number: 7, headSha: SHA }, { sameOrigin: false }), "pr-land");
  assert.equal(response.status, 403);
  assert.deepEqual(calls.lands, []);
});

test("POST /api/pr-land with a gate refusal answers 409 with the reason", async (t) => {
  const { ui } = await setup(t, { landed: async () => { throw new LandRefused("checks failure"); } });
  const response = await ui.handle(request("/api/pr-land", "POST", "alice", { number: 7, headSha: SHA }), "pr-land");
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /checks failure/);
});

test("POST /api/pr-land with a malformed head is refused before the gate", async (t) => {
  const { ui, calls } = await setup(t);
  const response = await ui.handle(request("/api/pr-land", "POST", "alice", { number: 7, headSha: "short" }), "pr-land");
  assert.equal(response.status, 400);
  assert.deepEqual(calls.lands, []);
});

test("a signed-in approve-and-land goes to the forge gate with the reviewed head", async (t) => {
  const { ui, calls } = await setup(t);
  const response = await ui.handle(request("/api/pr-land", "POST", "alice", { number: 7, headSha: SHA }), "pr-land");
  assert.equal(response.status, 201);
  assert.deepEqual(calls.lands, [[7, SHA]]);
  assert.equal((await response.json()).status, "auto-merge");
});
