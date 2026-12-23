// The fake Codex app server plus FAKE_CODEX_RATE_LIMITS: a JSON array of account/rateLimits/updated params sent at each turn/start.
import { createInterface } from "node:readline";
await import("./fake-codex-app-server.mjs");

createInterface({ input: process.stdin }).on("line", (line) => {
  if (JSON.parse(line).method !== "turn/start") return;
  for (const params of JSON.parse(process.env.FAKE_CODEX_RATE_LIMITS)) process.stdout.write(JSON.stringify({ method: "account/rateLimits/updated", params }) + "\n");
});
