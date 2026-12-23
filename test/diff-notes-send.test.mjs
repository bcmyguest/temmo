// A literal post, which the Diff tab's notes use, reaches its session alone: tags in quoted code are text.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { inboxTopic, loadConfig, sessionLabel } from "../lib/config.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { openTasks } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BASE = "http://127.0.0.1:8795";
const BODY = "A note on your diff:\n\na.md:1\n> ask @codex about #other-task\n\nCut this.";

async function fixture(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-notes-send-");
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: join(home, "state"), TEMMO_PEERS: "claude,codex" }), HOME: home, XDG_DATA_HOME: join(home, "data"), TEMMO_POLL_INTERVAL_MS: "0" };
  const cfg = loadConfig(env);
  await openTasks(cfg.project, env).add({ id: "other-task", title: "Other task" });
  const session = sessionLabel("p1");
  await recordSession({ ...loadConfig({ ...env, TEMMO_PEER: "claude" }), session }, { id: "p1", cwd: home, harness: "claude", event: "SessionStart" });
  const starts = [];
  const ui = createUi({ cfg, env, control: async () => ({ status: "woken" }), start: async (...args) => { starts.push(args); return { status: "starting" }; } });
  t.after(() => ui.close());
  const send = async fields => {
    const from = fake.state.publishes.length;
    const res = await ui.handle(new Request(`${BASE}/api/send`, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify({ target: `claude#${session}`, body: BODY, ...fields }) }), "send");
    await res.text();
    return { status: res.status, topics: fake.state.publishes.slice(from).filter(post => parseEnvelope(post.message)?.body === BODY).map(post => post.topic) };
  };
  return { send, starts, inbox: inboxTopic(cfg.project, "claude") };
}

test("a literal post goes to its session, and the tags in it redirect and start nothing", async t => {
  const { send, starts, inbox } = await fixture(t);
  assert.deepEqual(await send({ literal: true }), { status: 201, topics: [inbox] });
  assert.equal(starts.length, 0);
  // The same text as an ordinary post follows its #task tag away from the session.
  assert.notDeepEqual((await send({})).topics, [inbox]);
});

test("literal is for a post to one session", async t => {
  const { send } = await fixture(t);
  assert.equal((await send({ literal: true, target: "all" })).status, 400);
  assert.equal((await send({ literal: "yes" })).status, 400);
});
