// Attempts at one task do not read each other's messages: the stamp a session sends, the four readers that drop it, and
// the env that carries it into each sandboxed harness.
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeSandboxEnv, codexSandboxEnv } from "../runner/adapters/cli-sandbox.ts";
import { sessionMcpServers } from "../runner/adapters/cursor.mjs";
import { piSandboxEnv } from "../runner/adapters/pi-sandbox.ts";
import { serveEnv } from "../runner/adapters/opencode-sandbox.ts";
import { ATTEMPT_ENV, attemptEnv, attemptOf, fromSibling } from "../lib/attempt-mail.ts";
import { loadConfig, threadTopic } from "../lib/config.ts";
import { channelHistory, claimInbox, publishThreadPost, readInbox, sendMessage } from "../lib/messaging.ts";
import { codexMcpToml } from "../lib/sandbox-app.ts";
import { threadMessages } from "../lib/thread-channels.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const TASK = "th_00000000000000aa";
const OTHER_TASK = "th_00000000000000bb";

/** Two attempts at one task, an attempt at another task and a plain session, on one bus. */
async function world(t) {
  const bus = await startFakeNtfy();
  t.after(() => bus.close());
  const cfg = (peer, label, attempt) => loadConfig({
    HOME: tempDir(t, "compare-mail-"), TEMMO_URL: bus.url, TEMMO_PROJECT: "demo", TEMMO_PEER: peer, TEMMO_PEERS: "claude,codex",
    TEMMO_SESSION: label.repeat(16), ...attemptEnv(attempt),
  });
  return {
    bus, one: cfg("claude", "1", { of: TASK, n: 1 }), two: cfg("codex", "2", { of: TASK, n: 2 }),
    elsewhere: cfg("codex", "3", { of: OTHER_TASK, n: 2 }), plain: cfg("codex", "4"),
  };
}

const at = (cfg) => `${cfg.peer}#${cfg.session}`;
const bodies = (messages) => messages.map((m) => m.body);

test("a sibling's direct and project-chat messages reach neither inbox nor wait, and everyone else's do", async (t) => {
  const { one, two, elsewhere, plain } = await world(t);
  for (const [from, name] of [[two, "sibling"], [elsewhere, "other task"], [plain, "plain"]]) {
    await sendMessage(from, at(one), `${name} direct`);
    await sendMessage(from, "all", `@claude ${name} to all`);
  }
  assert.deepEqual(bodies(await readInbox(one, { peek: true })), ["other task direct", "plain direct", "@claude other task to all", "@claude plain to all"]);
  // wait and the hooks take their messages through the same claim.
  assert.deepEqual(bodies(await claimInbox(one)), ["other task direct", "plain direct", "@claude other task to all", "@claude plain to all"]);
});

test("channel_history leaves a sibling's posts out before it counts to the limit", async (t) => {
  const { one, two, plain } = await world(t);
  await sendMessage(plain, "all", "from outside");
  await sendMessage(one, "all", "my own");
  await sendMessage(two, "all", "how I solved it");
  assert.deepEqual(bodies(await channelHistory(one, { limit: 2 })), ["from outside", "my own"]);
  assert.deepEqual(bodies(await channelHistory(plain)), ["from outside", "my own", "how I solved it"]);
});

test("thread_messages leaves a sibling's posts out", async (t) => {
  const { bus, one, two } = await world(t);
  await publishThreadPost(one, TASK, "my own post");
  await publishThreadPost(two, TASK, "how I solved it");
  const events = bus.state.publishes.filter((p) => p.topic === threadTopic("demo", TASK)).map((p, i) => ({ id: `m${i}`, time: 1, message: p.message }));
  assert.equal(events.length, 2);
  const client = { channel: async () => ({ thread: { project: "demo", title: "Task" }, sessions: [] }), messages: async () => ({ events, more: false }) };
  assert.deepEqual(bodies((await threadMessages(one, TASK, { client })).messages), ["my own post"]);
  assert.deepEqual(bodies((await threadMessages(two, TASK, { client })).messages), ["how I solved it"]);
});

test("only a well-formed stamp of the same task and another number names a sibling", () => {
  const mine = attemptOf(attemptEnv({ of: TASK, n: 1 }));
  assert.deepEqual(mine, { attempt: `${TASK}:1` });
  assert.deepEqual(attemptOf({ [ATTEMPT_ENV]: "th_x:1" }), {});
  assert.equal(fromSibling(mine, { attempt: `${TASK}:2` }), true);
  for (const attempt of [`${TASK}:1`, `${OTHER_TASK}:2`, "2", undefined, 2]) assert.equal(fromSibling(mine, { attempt }), false);
  assert.equal(fromSibling({}, { attempt: `${TASK}:2` }), false);
});

test("every sandboxed harness hands the attempt to the process that reads messages", () => {
  const env = { PATH: "/usr/bin", ...attemptEnv({ of: TASK, n: 2 }) };
  const stamp = `${TASK}:2`;
  assert.equal(claudeSandboxEnv(env)[ATTEMPT_ENV], stamp);
  assert.equal(codexSandboxEnv(true, env)[ATTEMPT_ENV], stamp);
  assert.equal(piSandboxEnv(env, { approvals: "X", managed: true })[ATTEMPT_ENV], stamp);
  assert.equal(serveEnv(env)[ATTEMPT_ENV], stamp);
  // Cursor gets the server's env as a list, and Codex passes a server only the variables its config names.
  assert.ok(sessionMcpServers({ place: "openshell", project: "demo", env })[0].env.some((v) => v.name === ATTEMPT_ENV && v.value === stamp));
  assert.match(codexMcpToml("demo"), new RegExp(`\\[mcp_servers\\."temmo"\\]\\n[^[]*args = [^\\n]*\\nenv_vars = \\["${ATTEMPT_ENV}"\\]`));
});
