import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { WAIT_LABEL, alertLimit, chooseLimit } from "../lib/limit-alert.ts";
import { CONTINUE_MESSAGE, runLimitPlans } from "../lib/limit-plan-tick.ts";
import { sendMessage } from "../lib/messaging.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { startInFolder } from "./helpers/start-place.mjs";

const SESSION = "aabbccddeeff0011";
const ADDRESS = `alice#${SESSION}`;
const LISTED = { claude: ["sonnet"], codex: ["gpt-5"], cursor: [], opencode: [] };

// A card whose wait pick was stored five seconds ago. Times anchor to the real clock: the operator's sent-message
// stamp is written at Date.now(), so the pick must predate it for the stamp to count as "the operator wrote first".
async function card(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", PATH: tempDir(t, "no-bin-"), XDG_CONFIG_HOME: startInFolder(tempDir(t, "temmo-start-place-")) });
  const cfg = loadConfig(env);
  const now = Date.now() - 5000;
  const resetsAt = now + 7_200_000;
  const sent = await alertLimit({ ...cfg, session: SESSION }, { harness: "claude", limit: { window: "five_hour", windowName: "5-hour", resetsAt, verified: true, source: "test" }, listed: async () => LISTED, available: () => ["codex"], send: async () => {}, now });
  await chooseLimit(cfg, { env, id: sent.id, label: WAIT_LABEL, start: async () => { throw new Error("wait must not start anything"); }, now });
  return { env, cfg, resetsAt };
}

// The runner's project config carries no peer (loadProjects strips TEMMO_PEER); the tick must still read the
// member's own registry entry. No promptAt seam: the check reads what sendMessage and the hook really store.
const runnerCfg = (cfg) => ({ ...cfg, peer: "" });
const deps = (sends) => ({ send: async (_cfg, target, body) => { sends.push([target, body]); }, owned: () => ({ status: "idle" }) });

test("a message the operator sent the session from the app or phone stops the plan", async (t) => {
  const { env, cfg, resetsAt } = await card(t);
  // Sent the way the UI's send route sends one: the operator config to a single session (web/server/ui.ts).
  await sendMessage({ ...cfg, peer: "operator", session: "" }, ADDRESS, "hold on, I am fixing the limit");
  const sends = [];
  const result = await runLimitPlans({ env, projects: [runnerCfg(cfg)], now: resetsAt + 61_000, deps: deps(sends) });
  assert.deepEqual(sends, [], "the operator's message counts as writing first");
  assert.deepEqual(result.sent, []);
});

test("temmo's own system message and a project-chat post do not count as the operator writing", async (t) => {
  const { env, cfg, resetsAt } = await card(t);
  const operator = { ...cfg, peer: "operator", session: "" };
  await sendMessage(operator, ADDRESS, "compaction requested", { system: true });
  await sendMessage(operator, "all", "stand by, a fix is coming");
  const sends = [];
  await runLimitPlans({ env, projects: [runnerCfg(cfg)], now: resetsAt + 61_000, deps: deps(sends) });
  assert.deepEqual(sends, [[ADDRESS, CONTINUE_MESSAGE]]);
});

test("a prompt typed in the session's terminal still stops the plan", async (t) => {
  const { env, cfg, resetsAt } = await card(t);
  const dir = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ADDRESS}.json`), JSON.stringify({ id: ADDRESS, sessionId: SESSION, cwd: "/tmp", harness: "claude", lastOperatorPromptAt: Date.now() - 1000 }));
  const sends = [];
  await runLimitPlans({ env, projects: [runnerCfg(cfg)], now: resetsAt + 61_000, deps: deps(sends) });
  assert.deepEqual(sends, [], "the typed prompt still counts");
});
