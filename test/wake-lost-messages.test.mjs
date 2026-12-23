// A thread closed before the runner started is not in its memory, so a wake of it starts from the pump's inbox read. A direct
// message that arrived after that read and before the wake registered the thread reached neither the wake nor the stream's queue.
import assert from "node:assert/strict";
import test from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { claimInbox } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { setup, until } from "./helpers/runner-ctx.mjs";

const NATIVE = "codex-thread-closed-1";
const LABEL = sessionLabel(NATIVE);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A watching runner over one thread closed before it booted; `wrap` replaces parts of the durable log.
async function closedThread(t, { delivery = () => ({}), wrap = (durable) => durable } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  await recordSession({ ...ctx.cfg, peer: "codex", session: LABEL }, { id: NATIVE, cwd: ctx.root, harness: "codex", event: "stop" });
  const adapter = createFakeAdapter({ harness: "codex" });
  const say = (body) => fake.inject("temmo-demo--to--codex", JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: LABEL, operatorThread: true, ts: new Date().toISOString(), body }));
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", adapter]]), durable: wrap(openDurable(ctx.db)), env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0, delivery: delivery(say),
  });
  t.after(() => runner.stop());
  await runner.boot();
  await pause(50);
  const copies = (body) => adapter.calls.filter((c) => c.op === "send" && c.text.includes(body)).length;
  return { runner, say, copies };
}

test("a message that arrives between the pump's inbox read and the wake reaches the thread once", async (t) => {
  let late = false;
  const { runner, say, copies } = await closedThread(t, {
    delivery: (send) => ({
      claim: async (...args) => {
        const messages = await claimInbox(...args);
        if (messages.length && !late) {
          late = true;
          send("second message");
          // The stream hands it to the runner while the pump still holds the older read.
          await pause(150);
        }
        return messages;
      },
    }),
  });
  say("first message");
  await runner.pump();
  await until(() => copies("first message"), "the first message");
  await until(() => copies("second message"), "the second message");
  await pause(300);
  await runner.pump();
  assert.equal(copies("first message"), 1);
  assert.equal(copies("second message"), 1);
});

test("a message still being queued when its wake ends starts another wake", async (t) => {
  let queued = 0;
  const { runner, say, copies } = await closedThread(t, {
    wrap: (durable) => new Proxy(durable, {
      get(target, key) {
        const value = target[key];
        if (key !== "send") return typeof value === "function" ? value.bind(target) : value;
        return async (id, topic, message, opts) => {
          if (topic === "wake") { queued += 1; await pause(500); }
          return target.send(id, topic, message, opts);
        };
      },
    }),
  });
  say("first message, hang");
  await runner.pump();
  await until(() => copies("first message"), "the first message");
  say("second message");
  await until(() => queued === 1, "the second message joining the wake");
  await runner.interrupt(`codex#${LABEL}`);
  await until(() => copies("second message"), "the second message");
  assert.equal(copies("second message"), 1);
});
