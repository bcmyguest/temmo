// POST /api/compare op start (web/server/compare-start.ts): one commit, one sandbox decision and one thread for all
// attempts; a refused attempt leaves the others running; GET tells what each session does from its own record.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { comparisonFile, readComparison, sweepComparisons, writeComparison } from "../lib/comparison.ts";
import { loadConfig } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { nextAgent } from "../web/lib/compare.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ORIGIN = "http://127.0.0.1:8801";
const GIT_ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const AGENTS = [{ harness: "claude" }, { harness: "codex" }];
const THREAD = "th_00000000000000aa";

function repo(home) {
  const root = path.join(home, "demo");
  const git = (...args) => execFileSync("git", ["-C", root, ...GIT_ID, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git("commit", "--quiet", "--allow-empty", "-m", "one");
  git("branch", "older");
  git("commit", "--quiet", "--allow-empty", "-m", "two");
  return { root, git };
}

function threadStore() {
  const rows = [];
  const quiet = [];
  return {
    rows, quiet,
    list: async () => structuredClone(rows),
    get: async (id) => rows.find((row) => row.id === id),
    sync: async () => ({ assigned: [], created: 0 }),
    create: async (input) => { rows.push({ id: THREAD, status: "active", sessions: [], ...input }); return rows.at(-1); },
    moveSession: async (id, session) => { rows.find((row) => row.id === id).sessions.push(session); },
    setListening: async (...args) => { quiet.push(args); },
  };
}

/** A project with OpenShell on PATH and a runner that answers each start with `answer(input, n)`. */
async function world(t, { openshell = "#!/bin/sh\necho '{\"sandboxes\":[]}'\n", answer = (_, n) => ({ status: 201, body: { session: `x#${n}` } }), queued = () => [], health = 200, hosted } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "temmo-compare-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const [name, script] of [["claude"], ["codex"], ...(openshell ? [["openshell", openshell]] : [])]) {
    writeFileSync(path.join(bin, name), script ?? "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const { root, git } = repo(home);
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex", XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    TEMMO_SCOPE: "off", TEMMO_UI_ORIGIN: "x", TEMMO_RUNNER_SOCKET: socket,
  };
  const cfg = loadConfig(env);
  const starts = [];
  const runner = () => ({
    health: async () => ({ status: health, body: {} }),
    queuedStarts: async () => ({ status: 200, body: { starts: queued().map((id) => ({ id })) } }),
    start: async (input) => { starts.push(input); return answer(input, starts.length); },
  });
  const store = threadStore();
  let skew = 0;
  const ui = createUi({ cfg, env, runner, threadClient: () => store, models: async () => ({ claude: ["opus"], codex: [] }), now: () => Date.now() + skew, ...(hosted ? { hosted } : {}) });
  t.after(() => ui.close());
  const post = async (body, headers = {}) => {
    const response = await ui.compare(new Request(`${ORIGIN}/api/compare`, {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ op: "start", project: "demo", prompt: "Make search fast", agents: AGENTS, ...body }),
    }));
    return { status: response.status, body: await response.json() };
  };
  const get = async (thread = THREAD) => (await (await ui.compare(new Request(`${ORIGIN}/api/compare?project=demo&thread=${thread}`))).json()).comparison;
  /** Writes the record a runner session of attempt n would have. */
  const own = (n, fields) => {
    const harness = AGENTS[n - 1].harness;
    const label = `${n}`.repeat(16);
    const address = `${harness}#${label}`;
    writeOwned(cfg, { v: 1, address, harness, label, project: "demo", attempt: { of: THREAD, n }, place: "openshell", cwd: path.join(home, `wt-${n}`), status: "running", approvals: [], ...fields });
    return address;
  };
  return { cfg, store, starts, post, get, own, git, skip: (ms) => { skew += ms; } };
}

const settled = (get) => async () => {
  for (;;) {
    const view = await get();
    if (view.attempts.every((row) => !["waiting", "starting"].includes(row.state))) return view;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("every attempt starts from one resolved commit, on its own branch, in the sandbox, in one thread", async (t) => {
  const { cfg, store, starts, post, get, git } = await world(t);
  const made = await post({ base: "older" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.comparison.thread, THREAD);
  await settled(get)();
  const sha = git("rev-parse", "older");
  assert.deepEqual(starts.map(({ harness, place, base, branch, attempt, prompt }) => ({ harness, place, base, branch, attempt, prompt })), [
    { harness: "claude", place: "openshell", base: sha, branch: "compare/00000000-1", attempt: { of: THREAD, n: 1 }, prompt: "Make search fast" },
    { harness: "codex", place: "openshell", base: sha, branch: "compare/00000000-2", attempt: { of: THREAD, n: 2 }, prompt: "Make search fast" },
  ]);
  assert.equal(readComparison(cfg, THREAD).base, sha);
  await until(() => store.quiet.length === 2, "both in the thread");
  assert.equal(store.rows.length, 1);
  assert.deepEqual(store.quiet, [[THREAD, "x#1", false], [THREAD, "x#2", false]]);
});

test("one refused start leaves the other running and says why", async (t) => {
  const { post, get } = await world(t, { answer: (input) => (input.harness === "claude" ? { status: 409, body: { error: "Claude is not logged in" } } : { status: 201, body: { session: "codex#1" } }) });
  await post({});
  const view = await settled(get)();
  assert.equal(view.attempts[0].phase, "refused");
  assert.equal(view.attempts[0].reason, "Claude is not logged in");
  assert.equal(view.attempts[1].state, "started");
});

test("no sandbox: nothing starts on the host unless the operator allows it, then all attempts do", async (t) => {
  const { store, starts, post, get } = await world(t, { openshell: "" });
  const refused = await post({});
  assert.equal(refused.status, 409);
  assert.match(refused.body.noSandbox, /OpenShell is not installed/);
  assert.equal(starts.length + store.rows.length, 0);
  assert.equal((await post({ noSandbox: true })).status, 201);
  await settled(get)();
  assert.deepEqual(starts.map((start) => start.place), ["worktree", "worktree"]);
});

test("a bad request starts nothing and spends no gap", async (t) => {
  const { store, starts, post } = await world(t);
  for (const body of [{ agents: AGENTS.slice(1) }, { agents: [...AGENTS, ...AGENTS] }, { agents: [{ harness: "claude" }, { harness: "sh" }] }, { agents: [{ harness: "claude", model: "nope" }, { harness: "codex" }] }, { prompt: " " }, { base: "no-such" }, { base: "--all" }, { op: "x" }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await post({}, { Origin: "https://evil.example" })).status, 403);
  assert.equal(starts.length + store.rows.length, 0);
  assert.equal((await post({})).status, 201);
  assert.equal((await post({})).status, 429);
});

test("without a runner no thread is made", async (t) => {
  const { store, post } = await world(t, { health: 503 });
  assert.equal((await post({})).status, 503);
  assert.equal(store.rows.length, 0);
});

test("hosted mode refuses a comparison", async (t) => {
  const { post } = await world(t, { hosted: true });
  assert.equal((await post({})).status, 403);
});

test("each phase and place comes from the session's own record", async (t) => {
  const { post, get, own } = await world(t);
  await post({});
  await settled(get)();
  own(1, { status: "running" });
  own(2, { status: "running", approvals: [{ id: "a" }], place: "worktree" });
  let view = await get();
  assert.deepEqual(view.attempts.map((row) => [row.phase, row.place]), [["working", "sandbox"], ["needs-you", "host"]]);
  assert.equal(view.attempts[0].sandbox, "aic-cl-demo");
  assert.equal(view.stopped, false);
  own(1, { status: "idle", lastReport: { outcome: "success", text: "done" } });
  own(2, { status: "ended" });
  view = await get();
  assert.deepEqual(view.attempts.map((row) => row.phase), ["finished", "failed"]);
  assert.equal(view.stopped, true);
});

test("a start cut by a restart says so, and heals when its session shows up", async (t) => {
  const { cfg, get, own } = await world(t);
  const row = (n, state, fields) => ({ n, harness: AGENTS[n - 1].harness, name: "x", branch: `compare/00000000-${n}`, state, ...fields });
  writeComparison(cfg, { v: 1, thread: THREAD, project: "demo", prompt: "p", base: "a".repeat(40), from: "main", createdAt: 1, attempts: [row(1, "starting"), row(2, "waiting")] });
  const view = await get();
  assert.deepEqual(view.attempts.map((item) => item.reason), ["Temmo restarted while this agent was starting", "Temmo restarted before this agent started"]);
  own(1, {});
  assert.equal((await get()).attempts[0].phase, "working");
});

test("a queued attempt waits while the queue holds it, and is given up only some time after it left", async (t) => {
  let ids = ["q1"];
  const { post, get, skip } = await world(t, { queued: () => ids, answer: (input) => (input.harness === "claude" ? { status: 202, body: { queueId: "q1" } } : { status: 201, body: { session: "codex#1" } }) });
  await post({});
  assert.equal((await settled(get)()).attempts[0].phase, "queued");
  ids = [];
  assert.equal((await get()).attempts[0].phase, "starting");
  skip(6 * 60_000);
  assert.equal((await get()).attempts[0].reason, "It left the queue without starting");
});

test("records go with their thread, or 30 days after it was archived", async (t) => {
  const { cfg } = await world(t);
  const ids = ["1", "2", "3", "4"].map((n) => `th_${n.repeat(16)}`);
  for (const thread of ids) writeComparison(cfg, { v: 1, thread, project: "demo", prompt: "p", base: "a", from: "main", createdAt: 1, attempts: [] });
  const day = 24 * 60 * 60_000;
  sweepComparisons(cfg, [{ id: ids[0], status: "active", updatedAt: 0 }, { id: ids[1], status: "archived", updatedAt: 90 * day }, { id: ids[2], status: "archived", updatedAt: 10 * day }], 100 * day);
  assert.deepEqual(ids.map((id) => existsSync(comparisonFile(cfg, id))), [true, true, false, false]);
  assert.throws(() => comparisonFile(cfg, "../../etc"), /Invalid thread/);
});

test("an added agent is another one when there is one, else the first with the model picked for it", () => {
  assert.deepEqual(nextAgent([{ harness: "claude", model: "haiku" }], ["claude", "codex"]), { harness: "codex", model: "" });
  assert.deepEqual(nextAgent([{ harness: "claude", model: "haiku" }], ["claude"]), { harness: "claude", model: "haiku" });
  assert.deepEqual(nextAgent([{ harness: "claude" }], ["claude"]), { harness: "claude", model: "" });
});
