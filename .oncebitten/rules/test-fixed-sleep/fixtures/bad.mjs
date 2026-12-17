import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { claimInbox, sendMessage } from "../lib/messaging.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { peerEnv } from "./helpers/env.mjs";

test("a direct message reaches the idle session's inbox", async (t) => {
  const cfg = peerEnv(tempDir(t, "idle-inbox-"));
  await sendMessage(cfg, "claude#a", "hi");
  await delay(300);
  assert.equal((await claimInbox(cfg)).length, 1);
});
