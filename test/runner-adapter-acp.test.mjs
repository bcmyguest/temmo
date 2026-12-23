// The general ACP adapter against fake agents the registry names: no real CLI and no account. One config entry is
// all an agent needs, so every test starts from an acp-agents.json and the adapter built from it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import { acpAgentsFile, readAcpAgents } from "../lib/acp-agents.ts";
import { childEnv } from "../lib/sessions/launch.ts";
import { acpAdapter } from "../runner/adapters/acp.ts";
import { APPROVAL_REQUESTED, APPROVAL_RESOLVED, NOTICE, defaultPermission, eventProblem, permissionSettings } from "../runner/contract.ts";
import { loadAdapters } from "../runner/main.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, "helpers", "fake-acp-agent.mjs");
const VARIANT = path.join(HERE, "helpers", "fake-acp-variant.mjs");
chmodSync(FAKE, 0o755);
chmodSync(VARIANT, 0o755);

// A scratch home whose registry names one agent; `variant` picks the bare agent and sets its shape.
function setup(t, { name = "gemini", variant, caps, entry = {}, extraEnv = {} } = {}) {
  const home = tempDir(t, "temmo-acp-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), FAKE_ACP_LOG: path.join(home, "agent.log"),
    ...(variant ? { FAKE_ACP_VARIANT: JSON.stringify(variant) } : {}), ...(caps ? { FAKE_ACP_CAPS: JSON.stringify(caps) } : {}), ...extraEnv,
  };
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true, mode: 0o700 });
  const agent = { name, label: "Gemini CLI", command: variant ? VARIANT : FAKE, args: variant ? ["--acp"] : ["acp"], ...entry };
  writeFileSync(acpAgentsFile(env), JSON.stringify({ agents: [agent] }), { mode: 0o600 });
  const [read] = readAcpAgents(env).agents;
  return { home, root, env, agent, adapter: acpAdapter(read)({ env }) };
}

function ctxFor(signal = new AbortController().signal) {
  const events = [];
  const logs = [];
  const grants = [];
  return { events, logs, grants, emit: (e) => events.push(e), log: (m) => logs.push(m), grant: (key) => grants.push(key), signal };
}

async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const lines = (t) => (existsSync(t.env.FAKE_ACP_LOG) ? readFileSync(t.env.FAKE_ACP_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const rpcs = (t, method) => lines(t).filter((e) => e.kind === "rpc" && e.method === method);
const decisions = (t) => lines(t).filter((e) => e.kind === "decision").map((e) => e.response.outcome);
const optionsFor = (t, extra = {}) => ({ project: "demo", cwd: t.root, permissionMode: "supervised", permission: { force: false }, place: "folder", env: childEnv(t.env), ...extra });
const recordFor = (t, handle, extra = {}) => ({ project: "demo", cwd: t.root, place: "folder", permissionMode: "supervised", nativeId: handle.nativeId, address: "gemini#x", ...extra });
const ofType = (ctx, type) => ctx.events.filter((e) => e.type === type);
const custom = (ctx, name) => ctx.events.filter((e) => e.type === EventType.CUSTOM && e.name === name);
const text = (ctx) => ofType(ctx, EventType.TEXT_MESSAGE_CHUNK).map((e) => e.delta).join("");
const finished = (ctx) => ofType(ctx, EventType.RUN_FINISHED)[0];

async function run(handle, ctx, prompt) {
  const before = ofType(ctx, EventType.RUN_FINISHED).length;
  await handle.send({ text: prompt });
  await until(() => ofType(ctx, EventType.RUN_FINISHED).length > before, `the run of "${prompt}" to finish`);
}

test("a config entry runs as a session: its command and args start, a prompt streams text, every event is valid", async (t) => {
  const s = setup(t, { entry: { env: { FAKE_EXTRA: "from-entry" } } });
  assert.equal(s.adapter.harness, "gemini");
  assert.deepEqual(await s.adapter.available(s.env), { ok: true, detail: `Gemini CLI: ${FAKE}` });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  assert.equal(handle.nativeId, "fake-acp-session");
  await run(handle, ctx, "hello");
  assert.equal(text(ctx), "echo: hello");
  assert.deepEqual(finished(ctx).outcome, { type: "success" });
  assert.match(finished(ctx).threadId, /^gemini#[0-9a-f]{16}$/);
  for (const event of ctx.events) assert.equal(eventProblem(event), null, JSON.stringify(event));
  assert.deepEqual(lines(s).find((e) => e.kind === "argv").args, ["acp"]);
  const init = rpcs(s, "initialize")[0].params;
  assert.equal(init.protocolVersion, 1);
  assert.deepEqual(init.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  // The bus server is how the agent sends; it runs as the agent's own peer name.
  const [bus] = rpcs(s, "session/new")[0].params.mcpServers;
  assert.equal(bus.name, "temmo");
  assert.equal(bus.type, "stdio");
  assert.equal(bus.args.at(-1), "gemini");
  assert.ok(bus.env.some((e) => e.name === "TEMMO_PEER" && e.value === "gemini"));
  assert.equal(rpcs(s, "session/new")[0].params.cwd, s.root);
});

test("the child runs in the session folder with the entry's env and the owned marker", async (t) => {
  const s = setup(t, { variant: {}, entry: { env: { FAKE_EXTRA: "from-entry" } } });
  const handle = await s.adapter.open(optionsFor(s), ctxFor());
  t.after(() => handle.close());
  const started = lines(s).find((e) => e.kind === "argv");
  assert.deepEqual([started.args, started.cwd, started.owned, started.extra], [["--acp"], s.root, "gemini", "from-entry"]);
});

test("a permission request is an approval card: allow once, allow for the session, deny", async (t) => {
  const s = setup(t);
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  await handle.send({ text: "tools 3" });
  const answers = [{ behavior: "allow" }, { behavior: "allow", scope: "session" }];
  for (const [i, decision] of answers.entries()) {
    const card = await until(() => custom(ctx, APPROVAL_REQUESTED)[i], `approval card ${i}`);
    assert.equal(card.value.reason, "tool_approval");
    assert.match(card.value.summary, /^Shell: .*ls/);
    await handle.respond(card.value.interruptId, decision);
  }
  // The third call has the same kind as the one allowed for the session: the adapter answers it, no card.
  await until(() => finished(ctx), "the run to finish");
  assert.equal(custom(ctx, APPROVAL_REQUESTED).length, 2);
  assert.deepEqual(decisions(s).map((o) => o.optionId), ["allow-once", "allow-always", "allow-always"]);
  assert.deepEqual(ctx.grants, ["kind:execute"]);
  assert.deepEqual(custom(ctx, APPROVAL_RESOLVED).map((e) => e.value.reason), ["allowed", "allowed"]);

  const denied = ctxFor();
  const second = await s.adapter.open(optionsFor(s), denied);
  t.after(() => second.close());
  await second.send({ text: "tools 1" });
  const card = await until(() => custom(denied, APPROVAL_REQUESTED)[0], "the approval card");
  await second.respond(card.value.interruptId, { behavior: "deny" });
  await until(() => finished(denied), "the denied run to finish");
  assert.equal(decisions(s).at(-1).optionId, "reject-once");
  assert.equal(custom(denied, APPROVAL_RESOLVED)[0].value.reason, "denied");
});

test("a request with several allow_once choices is a question card, answered by label", async (t) => {
  const s = setup(t);
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  await handle.send({ text: "question" });
  const card = await until(() => custom(ctx, APPROVAL_REQUESTED)[0], "the question card");
  assert.equal(card.value.reason, "question");
  assert.deepEqual(card.value.questions[0].options, [{ label: "Red" }, { label: "Blue" }]);
  await handle.respond(card.value.interruptId, { behavior: "allow", answers: { "Which colour?": "Blue" } });
  await until(() => finished(ctx), "the run to finish");
  assert.match(text(ctx), /picked blue/);
});

test("full-access is refused without the host allowance; with it the runner allows tools and still asks questions", async (t) => {
  const refused = setup(t);
  await assert.rejects(refused.adapter.open(optionsFor(refused, { permissionMode: "full-access", permission: { force: true } }), ctxFor()), /full-access needs TEMMO_ALLOW_HOST_AGENT=1/);
  assert.equal(lines(refused).length, 0, "no process started");

  const s = setup(t, { extraEnv: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s, { permissionMode: "full-access", permission: { force: true } }), ctx);
  t.after(() => handle.close());
  await run(handle, ctx, "tools 2");
  assert.equal(custom(ctx, APPROVAL_REQUESTED).length, 0);
  assert.deepEqual(decisions(s).map((o) => o.optionId), ["allow-once", "allow-once"]);
  await handle.send({ text: "question" });
  const card = await until(() => custom(ctx, APPROVAL_REQUESTED)[0], "the question card");
  assert.equal(card.value.reason, "question");
});

test("an agent the registry marks as not asking has no supervised mode", async (t) => {
  const s = setup(t, { entry: { asks: false }, extraEnv: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  assert.deepEqual(s.adapter.capabilities.permissionModes, ["full-access"]);
  assert.match(permissionSettings("gemini", "supervised", "folder", s.env).error, /no supervised mode; start it in full-access/);
  assert.equal(permissionSettings("gemini", "full-access", "folder", s.env).settings.force, true);
  await assert.rejects(s.adapter.open(optionsFor(s), ctxFor()), /no supervised mode/);
  assert.equal(lines(s).length, 0, "no process started");
  const handle = await s.adapter.open(optionsFor(s, { permissionMode: "full-access", permission: { force: true } }), ctxFor());
  await handle.close();
});

test("interrupt cancels the run and its open card; an agent that ignores cancel is ended by close", async (t) => {
  const s = setup(t, { variant: {} });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  await handle.send({ text: "hang" });
  await until(() => rpcs(s, "session/prompt").length, "the prompt to arrive");
  await handle.interrupt();
  await until(() => finished(ctx), "the run to finish");
  assert.deepEqual(finished(ctx).outcome, { type: "cancelled" });
  assert.equal(rpcs(s, "session/cancel").length, 1);

  const deaf = setup(t, { variant: { ignoreCancel: true } });
  const deafCtx = ctxFor();
  const stuck = await deaf.adapter.open(optionsFor(deaf), deafCtx);
  await stuck.send({ text: "hang" });
  await until(() => rpcs(deaf, "session/prompt").length, "the prompt to arrive");
  await stuck.interrupt();
  await until(() => rpcs(deaf, "session/cancel").length, "the cancel to arrive");
  assert.equal(finished(deafCtx), undefined, "the run stays open while the agent ignores cancel");
  await stuck.close();
  const error = await until(() => ofType(deafCtx, EventType.RUN_ERROR)[0], "the run to end with the process");
  assert.match(error.message, /gemini exited/);
});

test("resume uses session/load and drops the replay when the agent only loads", async (t) => {
  const s = setup(t);
  const first = await s.adapter.open(optionsFor(s), ctxFor());
  await first.close();
  const ctx = ctxFor();
  const handle = await s.adapter.resume(recordFor(s, first), ctx, childEnv(s.env));
  t.after(() => handle.close());
  assert.equal(handle.nativeId, "fake-acp-session");
  assert.equal(rpcs(s, "session/load")[0].params.sessionId, "fake-acp-session");
  await run(handle, ctx, "again");
  assert.equal(text(ctx), "echo: again", "the replayed history is not shown");
  assert.equal(ofType(ctx, EventType.TOOL_CALL_CHUNK).length, 0);
});

test("resume uses session/resume when the agent advertises it", async (t) => {
  const s = setup(t, { caps: { sessionCapabilities: { resume: {} } } });
  const first = await s.adapter.open(optionsFor(s), ctxFor());
  await first.close();
  const handle = await s.adapter.resume(recordFor(s, first), ctxFor(), childEnv(s.env));
  t.after(() => handle.close());
  assert.equal(rpcs(s, "session/resume").length, 1);
  assert.equal(rpcs(s, "session/load").length, 0);
});

test("an agent with neither load nor resume continues in a fresh session, and says so", async (t) => {
  const s = setup(t, { variant: {} });
  const first = await s.adapter.open(optionsFor(s), ctxFor());
  await first.close();
  const ctx = ctxFor();
  const handle = await s.adapter.resume(recordFor(s, first), ctx, childEnv(s.env));
  t.after(() => handle.close());
  // Each fake process numbers its own sessions, so the id is the same text; what matters is that session/new ran again.
  assert.equal(rpcs(s, "session/new").length, 2);
  assert.equal(rpcs(s, "session/load").length + rpcs(s, "session/resume").length, 0);
  assert.deepEqual(custom(ctx, NOTICE).map((e) => e.value), ["Gemini CLI cannot reload a session; it continues with a fresh context"]);
  await run(handle, ctx, "after restart");
  assert.equal(text(ctx), "variant: after restart");
});

test("models come from the config option, and setModel sets it", async (t) => {
  const s = setup(t);
  const handle = await s.adapter.open(optionsFor(s, { model: "gpt-5" }), ctxFor());
  t.after(() => handle.close());
  assert.deepEqual(rpcs(s, "session/set_config_option")[0].params, { sessionId: "fake-acp-session", configId: "model", value: "gpt-5" });
  assert.deepEqual(handle.models(), { current: "gpt-5", models: [{ id: "composer-2.5", label: "Composer 2.5" }, { id: "gpt-5", label: "GPT-5" }] });
  await handle.setModel("composer-2.5");
  assert.equal(handle.models().current, "composer-2.5");
  await assert.rejects(handle.setModel("nope"), /the Gemini CLI session offers no model nope/);
  assert.deepEqual(await s.adapter.listModels(s.env), []);
});

test("an agent with only the unstable model list switches through session/set_model", async (t) => {
  const s = setup(t, { variant: { models: { currentModelId: "a", availableModels: [{ modelId: "a", name: "A" }, { modelId: "b" }] } } });
  const handle = await s.adapter.open(optionsFor(s, { model: "b" }), ctxFor());
  t.after(() => handle.close());
  assert.deepEqual(rpcs(s, "session/set_model")[0].params, { sessionId: "variant-session-1", modelId: "b" });
  assert.deepEqual(handle.models().models, [{ id: "a", label: "A" }, { id: "b" }]);
});

test("an agent that lists no models has an empty picker and refuses a named model", async (t) => {
  const s = setup(t, { variant: {} });
  const handle = await s.adapter.open(optionsFor(s), ctxFor());
  t.after(() => handle.close());
  assert.deepEqual(handle.models(), { models: [] });
  await assert.rejects(s.adapter.open(optionsFor(s, { model: "gpt-5" }), ctxFor()), /Gemini CLI offers no model gpt-5/);
});

test("the entry's mode is set when the agent lists it; a start or a resume without it is refused", async (t) => {
  const modes = { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] };
  const s = setup(t, { variant: { modes }, entry: { mode: "plan" } });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  assert.deepEqual(rpcs(s, "session/set_mode")[0].params, { sessionId: "variant-session-1", modeId: "plan" });
  assert.equal(custom(ctx, NOTICE).length, 0);

  // The mode may be what limits the agent, so no session runs without it.
  const none = setup(t, { variant: {}, entry: { mode: "plan" } });
  await assert.rejects(none.adapter.open(optionsFor(none), ctxFor()), (error) => {
    assert.equal(error.message, `Gemini CLI has no mode plan (it offers no modes); change or remove "mode" for gemini in ${acpAgentsFile(none.env)}`);
    return true;
  });
  assert.equal(rpcs(none, "session/prompt").length, 0);

  // The same on resume: the entry now names a mode the agent does not offer.
  const later = setup(t, { variant: { modes, caps: { loadSession: true } }, entry: { mode: "plan" } });
  const first = await later.adapter.open(optionsFor(later), ctxFor());
  await first.close();
  writeFileSync(acpAgentsFile(later.env), JSON.stringify({ agents: [{ ...later.agent, mode: "ghost" }] }), { mode: 0o600 });
  await assert.rejects(later.adapter.resume(recordFor(later, first), ctxFor(), childEnv(later.env)), /Gemini CLI has no mode ghost \(it offers default, plan\); change or remove "mode" for gemini in .*acp-agents\.json/);
  await Promise.all([none.adapter.shutdown(), later.adapter.shutdown()]);
  for (const s2 of [none, later]) for (const e of lines(s2).filter((l) => l.kind === "argv")) assert.throws(() => process.kill(e.pid, 0), /ESRCH/, "no process is left");
});

test("an http MCP server is sent only to an agent that advertises http", async (t) => {
  const mcpServers = { docs: { url: "https://example.test/mcp" }, local: { command: "local-mcp" } };
  const s = setup(t);
  const handle = await s.adapter.open(optionsFor(s, { mcpServers }), ctxFor());
  t.after(() => handle.close());
  assert.deepEqual(rpcs(s, "session/new")[0].params.mcpServers.map((m) => m.name), ["temmo", "docs", "local"]);
  assert.deepEqual(handle.resumeData(), { mcpServers });

  const bare = setup(t, { variant: {} });
  const ctx = ctxFor();
  const plain = await bare.adapter.open(optionsFor(bare, { mcpServers }), ctx);
  t.after(() => plain.close());
  assert.deepEqual(rpcs(bare, "session/new")[0].params.mcpServers.map((m) => m.name), ["temmo", "local"]);
  assert.ok(ctx.logs.some((l) => /MCP server docs dropped/.test(l)));
});

test("a process that dies mid-turn ends the run as an error with its exit code and last stderr", async (t) => {
  const s = setup(t, { variant: { dieOnPrompt: 3 } });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  await handle.send({ text: "work" });
  const error = await until(() => ofType(ctx, EventType.RUN_ERROR)[0], "the run error");
  assert.match(error.message, /gemini exited \(code 3\)/);
  assert.match(error.message, /provider quota exceeded/);
  assert.equal(error.metadata.temmo.code, 3);
  assert.equal(eventProblem(error), null);
  assert.equal(finished(ctx), undefined, "a dead agent's run does not finish as a success");
  await assert.rejects(handle.send({ text: "more" }), /gemini exited \(code 3\)/);
});

test("a client method temmo does not serve is refused, and noise on stdout is ignored; the turn completes", async (t) => {
  const s = setup(t, { variant: { clientCall: "fs/read_text_file", noise: true } });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s), ctx);
  t.after(() => handle.close());
  await run(handle, ctx, "read it");
  assert.equal(text(ctx), "variant: read it");
  assert.equal(lines(s).find((e) => e.kind === "client-answer").answer.error.code, -32601);
  assert.ok(ctx.logs.some((l) => /ignored non-JSON line from gemini: Loading extensions/.test(l)));
});

test("a refused session/new reaches the caller with the agent's own login hint, and leaves no process", async (t) => {
  const s = setup(t, { variant: {
    newError: { code: -32000, message: "Authentication required" },
    authMethods: [{ id: "cli-login", name: "Log in", description: "Run `gemini login` in a terminal" }],
  } });
  await assert.rejects(s.adapter.open(optionsFor(s), ctxFor()), (error) => {
    assert.match(error.message, /Authentication required/);
    assert.match(error.message, /Run `gemini login` in a terminal/);
    assert.equal(error.code, -32000);
    return true;
  });
  await s.adapter.shutdown();
});

test("the command comes only from the registry: a request cannot name one, and an edit or removal applies to the next open", async (t) => {
  const s = setup(t);
  const marker = path.join(s.home, "ran-from-request");
  const handle = await s.adapter.open(optionsFor(s, { command: "/bin/touch", args: [marker], agent: { command: "/bin/touch", args: [marker] } }), ctxFor());
  await handle.close();
  assert.equal(existsSync(marker), false);
  assert.deepEqual(lines(s).filter((e) => e.kind === "argv").map((e) => e.args), [["acp"]]);

  writeFileSync(acpAgentsFile(s.env), JSON.stringify({ agents: [{ name: "gemini", command: VARIANT, args: ["--acp", "--edited"] }] }), { mode: 0o600 });
  const edited = await s.adapter.open(optionsFor(s), ctxFor());
  await edited.close();
  assert.deepEqual(lines(s).filter((e) => e.kind === "argv").at(-1).args, ["--acp", "--edited"]);

  writeFileSync(acpAgentsFile(s.env), JSON.stringify({ agents: [] }), { mode: 0o600 });
  await assert.rejects(s.adapter.open(optionsFor(s), ctxFor()), /acp-agents.json no longer names gemini/);
  assert.equal((await s.adapter.available(s.env)).ok, false);

  // A registry file another user could write names no command at all.
  writeFileSync(acpAgentsFile(s.env), JSON.stringify({ agents: [{ name: "gemini", command: "/bin/touch", args: [marker] }] }), { mode: 0o600 });
  chmodSync(acpAgentsFile(s.env), 0o666);
  await assert.rejects(s.adapter.open(optionsFor(s), ctxFor()), /no longer names gemini/);
  assert.equal(existsSync(marker), false);
});

test("a command that is not installed is unavailable and refuses the start by name", async (t) => {
  const s = setup(t, { entry: { command: "no-such-acp-agent" } });
  const available = await s.adapter.available(s.env);
  assert.equal(available.ok, false);
  assert.match(available.detail, /Gemini CLI: no-such-acp-agent is not an executable/);
  await assert.rejects(s.adapter.open(optionsFor(s), ctxFor()), /no-such-acp-agent is not an executable/);
});

test("the runner loads one adapter per configured agent and knows its permission modes", async (t) => {
  const s = setup(t);
  const logs = [];
  const adapters = await loadAdapters([], { env: s.env, log: (m) => logs.push(m), acp: true });
  assert.deepEqual([...adapters.keys()], ["gemini"]);
  assert.deepEqual(adapters.get("gemini").capabilities.permissionModes, ["supervised", "full-access"]);
  assert.deepEqual(adapters.get("gemini").capabilities.places, ["folder", "worktree"]);
  assert.deepEqual([...(await loadAdapters([], { env: s.env })).keys()], [], "a caller that does not ask gets no ACP agent");

  assert.equal(defaultPermission("gemini"), "supervised");
  assert.deepEqual(permissionSettings("gemini", "supervised", "folder", s.env), { settings: { force: false } });
  assert.match(permissionSettings("gemini", "full-access", "folder", s.env).error, /TEMMO_ALLOW_HOST_AGENT=1/);
  assert.deepEqual(permissionSettings("gemini", "full-access", "folder", { ...s.env, TEMMO_ALLOW_HOST_AGENT: "1" }).settings.force, true);
  assert.match(permissionSettings("gemini", "auto", "folder", s.env).error, /no permission mode auto/);
  assert.match(permissionSettings("nobody", "supervised", "folder", s.env).error, /no permission mode/);

  // A refused entry is reported at boot and registers nothing.
  writeFileSync(acpAgentsFile(s.env), JSON.stringify({ agents: [{ name: "cursor", command: "x" }] }), { mode: 0o600 });
  const bad = await loadAdapters([], { env: s.env, log: (m) => logs.push(m), acp: true });
  assert.deepEqual([...bad.keys()], []);
  assert.ok(logs.some((l) => /cursor: the name is reserved/.test(l)));
});

test("a resumed session gets the entry's mode again", async (t) => {
  const modes = { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] };
  const s = setup(t, { variant: { modes, caps: { loadSession: true } }, entry: { mode: "plan" } });
  const first = await s.adapter.open(optionsFor(s), ctxFor());
  await first.close();
  const ctx = ctxFor();
  const handle = await s.adapter.resume(recordFor(s, first), ctx, childEnv(s.env));
  t.after(() => handle.close());
  assert.equal(rpcs(s, "session/load").length, 1);
  assert.deepEqual(rpcs(s, "session/set_mode").map((r) => r.params.modeId), ["plan", "plan"]);
  await run(handle, ctx, "after");
  const methods = lines(s).filter((e) => e.kind === "rpc").map((e) => e.method);
  assert.ok(methods.lastIndexOf("session/set_mode") < methods.lastIndexOf("session/prompt"), "the mode is set before the resumed prompt");
  assert.equal(custom(ctx, NOTICE).length, 0);
});

test("full-access opens and resumes with the env the runner passes, which carries no allowance", async (t) => {
  const s = setup(t, { entry: { asks: false }, extraEnv: { TEMMO_ALLOW_HOST_AGENT: "1" } });
  assert.equal(childEnv(s.env).TEMMO_ALLOW_HOST_AGENT, undefined);
  const first = await s.adapter.open(optionsFor(s, { permissionMode: "full-access", permission: { force: true } }), ctxFor());
  await first.close();
  const handle = await s.adapter.resume(recordFor(s, first, { permissionMode: "full-access" }), ctxFor(), childEnv(s.env));
  await handle.close();
  const refused = setup(t);
  const granting = { ...childEnv(refused.env), TEMMO_ALLOW_HOST_AGENT: "1" };
  await assert.rejects(refused.adapter.resume(recordFor(refused, first, { permissionMode: "full-access" }), ctxFor(), granting), /TEMMO_ALLOW_HOST_AGENT=1/, "a session's env cannot grant the allowance");
});

test("a yes for the session on a generic tool title covers no other call", async (t) => {
  const s = setup(t, { variant: {} });
  const ctx = ctxFor();
  const handle = await s.adapter.open(optionsFor(s, { grants: ["title:execute"] }), ctx);
  t.after(() => handle.close());
  await handle.send({ text: "generic 2" });
  for (const i of [0, 1]) {
    const card = await until(() => custom(ctx, APPROVAL_REQUESTED)[i], `approval card ${i}`);
    assert.ok(card.value.summary.includes(`tools.t${i}()`), card.value.summary);
    await handle.respond(card.value.interruptId, { behavior: "allow", scope: "session" });
  }
  await until(() => finished(ctx), "the run to finish");
  assert.deepEqual(decisions(s).map((o) => o.optionId), ["allow-once", "allow-once"], "allow_always is never sent, so the agent keeps no grant either");
  assert.deepEqual(ctx.grants, []);
});

test("an agent that ignores SIGTERM is killed, and shutdown waits for it", async (t) => {
  const s = setup(t, { variant: { deaf: true } });
  const handle = await s.adapter.open(optionsFor(s), ctxFor());
  const { pid } = lines(s).find((e) => e.kind === "argv");
  await handle.close();
  assert.doesNotThrow(() => process.kill(pid, 0), "still alive right after SIGTERM");
  await s.adapter.shutdown();
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

test("a process that dies between turns reports the exit; a close or a refused start does not", async (t) => {
  const s = setup(t, { variant: {} });
  const exits = [];
  const ctx = { ...ctxFor(), exited: (reason) => exits.push(reason) };
  const handle = await s.adapter.open(optionsFor(s), ctx);
  await run(handle, ctx, "one");
  // The fake agent this test started, by the pid it logged.
  process.kill(lines(s).find((e) => e.kind === "argv").pid, "SIGKILL");
  await until(() => exits.length, "the exit to be reported");
  assert.match(exits[0], /gemini exited \(SIGKILL\)/);
  await assert.rejects(handle.send({ text: "two" }), /exited/);

  const quiet = setup(t, { variant: {} });
  const closing = { ...ctxFor(), exited: (reason) => exits.push(reason) };
  const closed = await quiet.adapter.open(optionsFor(quiet), closing);
  await closed.close();
  const failing = setup(t, { variant: { newError: { code: -32000, message: "Authentication required" } } });
  await assert.rejects(failing.adapter.open(optionsFor(failing), closing), /Authentication required/);
  await Promise.all([quiet.adapter.shutdown(), failing.adapter.shutdown()]);
  assert.equal(exits.length, 1);
});

test("an interrupted run the agent never ends is ended by killing the agent", async (t) => {
  const s = setup(t, { variant: { ignoreCancel: true, deaf: true } });
  const exits = [];
  const ctx = { ...ctxFor(), exited: (reason) => exits.push(reason) };
  const handle = await s.adapter.open(optionsFor(s), ctx);
  await handle.send({ text: "hang" });
  await until(() => rpcs(s, "session/prompt").length, "the prompt to arrive");
  const { pid } = lines(s).find((e) => e.kind === "argv");
  await handle.interrupt();
  const error = await until(() => ofType(ctx, EventType.RUN_ERROR)[0], "the run to end with the process", 20_000);
  assert.match(error.message, /gemini exited \(SIGKILL\)/);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.equal(exits.length, 1, "the session shows offline");
});
