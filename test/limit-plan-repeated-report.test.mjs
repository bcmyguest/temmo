// A second limit report after the operator wrote: the report must move the session's latest-report mark on the
// open plan (lib/limit-plan.ts noteRepeatedReport, lib/limit-wait.ts), so the due tick (lib/limit-plan-tick.ts)
// still continues the session — unless the operator wrote after this report. Every step runs through the real
// entry points: alertLimit, chooseLimit, recordSession, sendMessage and runLimitPlans; no hand-written cards.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, chooseLimit } from "../lib/limit-alert.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { sendMessage } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { writeJson } from "../lib/store.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { startInFolder } from "./helpers/start-place.mjs";
import { tempDir } from "./helpers/tmp.mjs";

// The registry labels a session by the first 16 hex of the sha256 of its harness session id (sessionLabel); the
// raw id below is what the hook passes recordSession, and SESSION is the label the registry file and address carry.
const RAW = "aabbccddeeff0011";
const SESSION = sessionLabel(RAW);
const ADDRESS = `alice#${SESSION}`;
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };
const noStart = async () => { throw new Error("a wait must not start anything"); };

// A card for this session with its wait stored: picked, the operator chose "Wait for reset" five seconds ago;
// auto, defaults.json "limitAction": "wait" stored the plan from the report itself. Times anchor to the real
// clock: sendMessage and the hook stamp Date.now(), so every later write must postdate the pick.
async function card(t, action) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-home-");
  if (action) writeJson(join(home, ".config", "temmo", "defaults.json"), { limitAction: action });
  const env = peerEnv(fake, { peer: "alice", HOME: home, PATH: tempDir(t, "no-bin-"), XDG_CONFIG_HOME: startInFolder(home) });
  const cfg = loadConfig(env);
  const now = Date.now() - 5000;
  const resetsAt = now + 7_200_000;
  const posts = [];
  const send = async (...args) => { posts.push(args); };
  const report = (at) => alertLimit({ ...cfg, session: SESSION }, {
    harness: "claude", limit: { window: "five_hour", windowName: "5-hour", resetsAt, verified: true, source: "test" },
    env, send, now: at, listed: async () => LISTED, available: () => [], start: noStart, ...(action ? { auto: true } : {}),
  });
  const first = await report(now);
  const id = first.id;
  if (!action) await chooseLimit(cfg, { env, id, label: WAIT_LABEL, start: noStart, now });
  return { env, cfg, resetsAt, posts, report, id };
}

// The operator writing first: a message from the app or phone (stamped by the real sendMessage) or a prompt
// typed in the session's terminal (stamped by the real recordSession entry the hook calls).
async function wrote(s, kind, at) {
  if (kind === "message") await sendMessage({ ...s.cfg, peer: "operator", session: "" }, ADDRESS, "hold on, I am fixing the limit");
  else await recordSession({ ...s.cfg, session: SESSION }, { id: RAW, cwd: "/tmp", harness: "claude", event: "UserPromptSubmit", operatorPromptAt: at });
}

// The due tick over this project, with the runner's peer-less project config and a counted send seam.
async function tick(s) {
  const sends = [];
  const result = await runLimitPlans({
    env: s.env, projects: [{ ...s.cfg, peer: "" }], now: s.resetsAt + 61_000,
    deps: { send: async (_cfg, target, body) => { sends.push([target, body]); }, owned: () => ({ status: "idle" }) },
  });
  return { sends, result };
}

test("picked: a report after the operator's message continues the session once", async (t) => {
  const s = await card(t);
  await wrote(s, "message");
  const again = await s.report(Date.now() + 1); // the report lands after the message's stamp
  assert.equal(again.status, "duplicate");
  assert.equal(s.posts.length, 1, "the repeated report posted no second line");
  const { sends, result } = await tick(s);
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
  assert.deepEqual(result.sent, [ADDRESS]);
});

test("picked: a typed prompt before a later report continues the session once", async (t) => {
  const s = await card(t);
  const typed = Date.now();
  await wrote(s, "typed", typed);
  const again = await s.report(typed + 1);
  assert.equal(again.status, "duplicate");
  assert.equal(s.posts.length, 1, "the repeated report posted no second line");
  const { sends } = await tick(s);
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
});

test("picked: a message with no later report still stops the plan", async (t) => {
  const s = await card(t);
  await wrote(s, "message");
  const { sends, result } = await tick(s);
  assert.deepEqual(sends, []);
  assert.deepEqual(result.sent, []);
});

test("picked: a typed prompt with no later report still stops the plan", async (t) => {
  const s = await card(t);
  await wrote(s, "typed", Date.now());
  const { sends } = await tick(s);
  assert.deepEqual(sends, []);
});

test("auto: a report after the operator's message continues the session once", async (t) => {
  const s = await card(t, "wait");
  await wrote(s, "message");
  const again = await s.report(Date.now() + 1);
  assert.equal(again.status, "duplicate");
  assert.equal(s.posts.length, 1, "the repeated report posted no second line");
  const { sends, result } = await tick(s);
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
  assert.deepEqual(result.sent, [ADDRESS]);
});

test("auto: a typed prompt before a later report continues the session once", async (t) => {
  const s = await card(t, "wait");
  const typed = Date.now();
  await wrote(s, "typed", typed);
  const again = await s.report(typed + 1);
  assert.equal(again.status, "duplicate");
  assert.equal(s.posts.length, 1, "the repeated report posted no second line");
  const { sends } = await tick(s);
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
});

test("auto: a message with no later report still stops the plan", async (t) => {
  const s = await card(t, "wait");
  await wrote(s, "message");
  const { sends, result } = await tick(s);
  assert.deepEqual(sends, []);
  assert.deepEqual(result.sent, []);
});

test("auto: a typed prompt with no later report still stops the plan", async (t) => {
  const s = await card(t, "wait");
  await wrote(s, "typed", Date.now());
  const { sends } = await tick(s);
  assert.deepEqual(sends, []);
});
