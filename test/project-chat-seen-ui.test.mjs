// Project chat's "seen by" (docs: task project-chat-show-which-agents-are-liste): the UI state carries each
// project-chat post's readers from bus receipts. A claim counts, a peek does not, and a session chat carries none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { claimInbox, publishStatus, readInbox } from "../lib/messaging.ts";
import { sendReceipts, settleReceipts } from "../lib/receipts.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8796";

test("a project-chat post carries seenBy from receipts: a claim counts, a peek does not, and a session chat has none", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const bob = { ...loadConfig(peerEnv(fake, { peer: "bob" })), session: "0000000000000001" };
  await publishStatus(bob, { event: "start", harness: "codex" });
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "alice" })) });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const post = await ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body: "@bob anyone there" }),
  }), "send");
  assert.equal(post.status, 201);
  const state = async (query = "") => (await sse(ui.events(new Request(`${base}/api/events${query}`, { signal: ctrl.signal }))).next()).value.data;
  const shown = async () => (await state()).messages.find((m) => m.body === "@bob anyone there");

  assert.deepEqual((await shown()).seenBy, []);
  await readInbox(bob, { peek: true });
  await settleReceipts();
  assert.deepEqual((await shown()).seenBy, [], "a peek publishes no receipt");

  sendReceipts(bob, (await claimInbox(bob)).map((m) => m.id));
  sendReceipts(bob, [(await shown()).id]);
  await settleReceipts();
  const deadline = Date.now() + 5_000;
  let message = await shown();
  while (message.seenBy.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    message = await shown();
  }
  assert.deepEqual(message.seenBy, ["bob#0000000000000001"], "the same session reading twice counts once");

  const session = await state("?session=bob%230000000000000001");
  assert.ok(session.messages.every((m) => !("seenBy" in m)), "a session chat carries no seenBy");
});
