#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
import fs from "node:fs";
import { claimInbox } from "../lib/messaging.ts";

const { loadConfig, ownEnv } = await import("../lib/config.ts");
const { hookOutput } = await import("../lib/format.ts");
const { publishStatus } = await import("../lib/status.ts");

async function main() {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const cfg = loadConfig(ownEnv(process.env));
  if (input.hook_event_name === "Stop") return hookOutput(await claimInbox(cfg));
  await publishStatus(cfg, { event: input.hook_event_name });
}
await main();
