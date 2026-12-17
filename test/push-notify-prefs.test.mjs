import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { askQuestion } from "../lib/questions.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a switched-off type or a muted project sends no push; turning them back on does", async (t) => {
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  const root = tempDir(t, "temmo-prefs-root-");
  const xdg = tempDir(t, "temmo-prefs-xdg-");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const env = { ...peerEnv(ntfy, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  const bob = { ...loadConfig(peerEnv(ntfy, { peer: "bob" })), session: "0000000000000001" };
  const sent = [];
  const push = { notify: async (id, payload) => { sent.push(payload.body); return {}; } };
  const ui = createUi({ cfg: loadConfig(env), env, push });
  t.after(() => ui.close());
  const post = (body) => ui.handle(new Request(`${base}/api/notify-prefs`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }),
  }), "notify-prefs");
  // The UI decides each push before it broadcasts the state that lists the question, so a listed question had its chance.
  const ask = async (text) => {
    await askQuestion(bob, text, { seconds: 0 });
    await stateWhere(ui, "project=demo", (data) => data.decisions?.some((item) => String(item.body).includes(text)));
  };

  assert.equal((await post({ type: "decision", on: false })).status, 200);
  await ask("Decisions off?");
  assert.equal((await post({ type: "message", on: false })).status, 200);
  assert.equal((await post({ type: "decision", on: true })).status, 200);
  await ask("Decisions on again?");
  await until(() => sent.includes("Decisions on again?"));
  assert.equal(sent.includes("Decisions off?"), false, "a question while decisions are off sends no push");

  assert.equal((await post({ mute: true })).status, 200);
  await ask("Muted project?");
  assert.equal((await post({ mute: false })).status, 200);
  await ask("Unmuted project?");
  await until(() => sent.includes("Unmuted project?"));
  assert.equal(sent.includes("Muted project?"), false, "a muted project sends no push");

  const state = await stateWhere(ui, "project=demo", (data) => Boolean(data.notifyPrefs));
  assert.deepEqual(state.notifyPrefs, { off: ["message"], muted: [] }, "open tabs see the stored switches");
  assert.equal((await post({ type: "loud", on: false })).status, 400);
});
