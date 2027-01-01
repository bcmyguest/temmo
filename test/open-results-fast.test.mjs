// Large tool results, pictures and the history archive are found in a worker thread (web/server/history-reader.ts), for the same readers as before.
import assert from "node:assert/strict";
import { StatementSync } from "node:sqlite";
import { test } from "node:test";
import { activityTopic, broadcastTopic, loadConfig } from "../lib/config.ts";
import { publish } from "../lib/messaging.ts";
import { historyFile, openHistory } from "../web/server/history.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BASE = "http://127.0.0.1:8795";
const MANY = 20_000;
const START = 1_700_000_000;

const activity = (type, fields) => JSON.stringify({ v: 1, kind: "activity", from: "bob", session: "0123456789abcdef", type, ...fields });
const chat = (body, fields = {}) => JSON.stringify({ v: 1, kind: "msg", from: "bob", to: "all", body, ...fields });
const file = (name, type) => ({ attachment: { name, type, size: 4, url: "http://bus/file/" + name } });

// A UI whose stored history holds `rows` of [topic, event]; its bus has only what `build` publishes, so the download of another found file fails with 502.
async function uiWith(t, build) {
  const fake = await startFakeNtfy();
  const stateDir = tempDir(t, "temmo-results-");
  const env = peerEnv(fake, { peer: "operator", stateDir });
  const cfg = loadConfig(env);
  assert.ok(historyFile(cfg).startsWith(stateDir), "the test must not open another state folder");
  const history = openHistory(cfg);
  let count = 0;
  for (const [topic, events] of await build(broadcastTopic(cfg.project), activityTopic(cfg.project), cfg))
    history.add(topic, events.map(event => ({ id: "e" + count, time: START + count++, topic, ...event })));
  history.close();
  const ui = createUi({ cfg, env });
  t.after(async () => { await ui.close(); await fake.close(); });
  const post = async (action, body, query = "") => {
    const reply = await ui.handle(new Request(`${BASE}/api/${action}?${query}`, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify(body) }), action);
    return { status: reply.status, body: await reply.json() };
  };
  return { ui, post };
}
const filler = (count = 600) => Array.from({ length: count }, (_, n) => ({ message: activity("text", { output: "row " + n }) }));

test("a file is served only when a stored event carries it, however old the event is", async t => {
  const { ui } = await uiWith(t, (shared, rows) => [
    [rows, [{ message: activity("tool_result", { output: "cut" }), ...file("oldresult.txt", "text/plain; charset=utf-8") }, { message: activity("text", { output: "see /file/onlynamed.txt" }) }, ...filler()]],
    [shared, [{ message: chat("old picture"), ...file("oldpicture.png", "image/png") }, { message: chat("see /file/onlynamed.png") }, { message: chat("notes"), ...file("chattext.txt", "text/plain") },
      ...Array.from({ length: 600 }, (_, n) => ({ message: chat("later " + n) }))]],
  ]);
  const status = async name => (await ui.file(name)).status;
  assert.equal(await status("oldresult.txt"), 502, "found in the history; the bus no longer holds the file");
  assert.equal(await status("oldpicture.png"), 502);
  assert.equal(await status("onlynamed.txt"), 404, "a name in an activity row's text opens nothing");
  assert.equal(await status("onlynamed.png"), 404, "a name in a message's text opens nothing");
  assert.equal(await status("unknown.txt"), 404);
  assert.equal(await status("chattext.txt"), 404, "a text file on a chat topic is never served");
});

test("an old large result downloads whole, and a repeat needs no second body", async t => {
  const output = "line of a long result\n".repeat(5000);
  let name = "";
  const { ui } = await uiWith(t, async (shared, rows, cfg) => {
    // The sender keeps a copy in its own folder, so the UI has to download the file.
    const sender = { ...cfg, stateDir: tempDir(t, "temmo-sender-") };
    let sent;
    await publish(sender, rows, activity("tool_result", { output: "cut" }), { attach: { filename: "output.txt", data: Buffer.from(output) }, onPublished: event => { sent = event; } });
    name = sent.attachment.url.split("/").pop();
    return [[rows, [{ message: sent.message, attachment: sent.attachment }, ...filler()]]];
  });
  const first = await ui.file(name);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await first.text(), output);
  const again = await ui.file(name, new Request(BASE, { headers: { "if-none-match": first.headers.get("etag") } }));
  assert.equal(again.status, 304);
});

test("another request is answered while a file is looked up in a long history", async t => {
  const { ui } = await uiWith(t, (shared, rows) => [[rows, filler(MANY)], [shared, [{ message: chat("hello") }]]]);
  const order = [];
  await Promise.all([
    ui.file("unknown.txt").then(reply => order.push("file " + reply.status)),
    ui.file("../bad").then(() => order.push("other")),
  ]);
  assert.deepEqual(order, ["other", "file 404"]);
});

test("the archive lists an old session's prompts and the text a message replies to, and reads them off the server's thread", async t => {
  const { ui, post } = await uiWith(t, (shared, rows) => [
    [rows, [{ id: "ask", message: activity("prompt", { input: "An old typed prompt" }) }, { id: "said", message: activity("text", { output: "An old final text" }) }, ...filler(MANY)]],
    [shared, [{ id: "first", message: chat("An old shared post") }, { message: chat("It answers", { replyTo: "said" }) }]],
  ]);
  const reads = t.mock.method(StatementSync.prototype, "all").mock;
  const archive = await post("history", { query: "old" });
  const rows = reads.calls.reduce((sum, call) => sum + (call.result?.length ?? 0), 0);
  reads.restore();
  assert.ok(rows < 1000, `the server's own thread read ${rows} rows`);
  assert.deepEqual(archive.body.messages.map(item => item.body).sort(), ["An old shared post", "An old typed prompt"]);
  const all = await post("history", { query: "It answers" });
  assert.equal(all.body.messages[0].quote.body, "An old final text");
});
