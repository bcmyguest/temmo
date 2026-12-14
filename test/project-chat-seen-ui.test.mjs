import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { publishStatus, readInbox } from "../lib/messaging.ts";
import { sendReceipts, settleReceipts } from "../lib/receipts.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8796";

test("project chat state: seenBy names each reader once, a peek adds none, listening lists the online sessions", { timeout: 15000 }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const peer = (name, session) => ({ ...loadConfig(peerEnv(fake, { peer: name })), session });
  const bob = peer("bob", "0000000000000001");
  const carol = peer("carol", "0000000000000003");
  await publishStatus(bob, { event: "start", harness: "codex" });
  await publishStatus(carol, { event: "start", harness: "claude" });
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "alice" })) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const post = (body) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), "send");
  const all = sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal })));
  // Reads project chat states until check(message, state) holds for the message with this body.
  const until = async (body, check) => {
    for (;;) {
      const { done, value } = await all.next();
      assert.ok(!done, `stream ended before ${body} matched`);
      const m = value.event === "state" && value.data.messages.find((item) => item.body === body);
      if (m && check(m, value.data)) return { message: m, state: value.data };
    }
  };

  const body = "@bob @carol anyone there";
  assert.equal((await post({ target: "all", body })).status, 201);
  const sent = await until(body, (m) => Array.isArray(m.seenBy));
  assert.deepEqual(sent.message.seenBy, []);
  assert.deepEqual(sent.state.listening.filter((id) => /^(bob|carol)#/.test(id)), ["bob#0000000000000001", "carol#0000000000000003"]);

  assert.equal((await readInbox(carol, { peek: true })).length, 1);
  const [delivered] = await readInbox(bob);
  sendReceipts(bob, [delivered.id]);
  await settleReceipts();
  const once = await until(body, (m) => m.seenBy.length > 0);
  assert.deepEqual(once.message.seenBy, ["bob#0000000000000001"], "bob counts once; carol's peek adds no reader");

  await readInbox(carol);
  const both = await until(body, (m) => m.seenBy.length > 1);
  assert.deepEqual(both.message.seenBy, ["bob#0000000000000001", "carol#0000000000000003"]);
  assert.equal(both.message.seenBy.includes("alice"), false, "the operator's own reads never count");
});
