import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { claimInbox, sendMessage } from "../lib/messaging.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { peerEnv } from "./helpers/env.mjs";

test("a direct message reaches the idle session's inbox", async (t) => {
  const cfg = peerEnv(tempDir(t, "idle-inbox-"));
  await sendMessage(cfg, "claude#a", "hi");
  let got = [];
  for (const end = Date.now() + 4000; got.length === 0 && Date.now() < end;) {
    got = await claimInbox(cfg);
    if (got.length === 0) await delay(20);
  }
  assert.equal(got.length, 1, "the message never reached the inbox");
});
