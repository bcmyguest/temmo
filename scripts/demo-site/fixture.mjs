// The demo workspace: two invented projects, six threads across four harnesses, tasks, pull requests, a waiting question and approval.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startFakeNtfy } from "../../test/helpers/fake-ntfy.mjs";
import { fixtureModels } from "../../tools/smoke-ui.mjs";

export const PROJECT = "harbor-web";
export const API = "harbor-api";
const PEERS = "claude,codex,cursor,opencode";
// Session labels: twelve to sixteen hex digits, one per invented agent.
const LEAD = "a1f0c3d2e4b5968a";
const HELPER = "b2e1d4c3f5a6978b";
const SETTINGS = "c3d2e5f4a6b7089c";
const COPY = "d4e3f6a5b7c8190d";
const EXPORT = "e5f4a7b6c8d9201e";
const LIMITS = "f607b8c7d9e0312f";
const DOCS = "0718c9d8e0f1423a";
const APPROVAL_ID = "3c4d5e6f7a8b";
const QUESTION_ID = "5e6f7a8b9c0d";
const SHA = {
  settings: "4f1c2a9e7b3d5f60a1c2e3d4f5a6b7c8d9e0f1a2",
  invoice: "9b8a7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
  limits: "2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e",
};

/** Starts the UI on the fake workspace under dir; returns its url and a close(). */
export async function demoFixture(dir) {
  const { createUi, installUi } = await import("../../web/server/ui.ts");
  const { activityTopic, broadcastTopic, loadProjects, sessionLabel } = await import("../../lib/config.ts");
  const { addTask, taskStoreFile, writeStore } = await import("../../lib/tasks.ts");
  const { buildActivity } = await import("../../lib/activity.ts");
  const { writeState } = await import("../../lib/state.ts");
  const { processStart } = await import("../../lib/process.ts");
  const { prRows } = await import("../../lib/pr-flow.ts");
  const fake = await startFakeNtfy();
  const env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), XDG_DATA_HOME: join(dir, "data"), TEMMO_STATE_DIR: join(dir, "state") };
  const roots = { [PROJECT]: join(dir, PROJECT), [API]: join(dir, API) };
  // Each checkout is a git repository with a base commit on main; the agents' worktrees are real ones, so the diff reads them.
  const GIT = ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid"];
  const git = (cwd, args) => execFileSync("git", [...GIT, ...args], { cwd, stdio: "ignore" });
  const BASE = { "src/webhook.ts": "const wait = 1000;\nretry(wait);\n", "src/settings.tsx": "  padding: 24px;\n", "src/onboarding.tsx": "export const welcome = \"Welcome\";\n",
    "src/export/csv.ts": "export const columns = [\"total\"];\n", "src/api/limits.ts": "res.set(\"X-Limit\", limit);\n" };
  for (const root of Object.values(roots)) {
    mkdirSync(root, { recursive: true });
    git(root, ["init", "-q", "-b", "main"]);
    for (const [file, text] of Object.entries(BASE)) { mkdirSync(join(root, file, ".."), { recursive: true }); writeFileSync(join(root, file), text); }
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "Start the sample checkout"]);
  }
  const stores = {
    [PROJECT]: [
      ["retry-cap", "Cap webhook retries at five tries", "P1", "building"],
      ["checkout-copy", "Write the checkout error copy", "P2", "open"],
      ["settings-save", "Keep the save button on screen at 360 px", "P2", "review"],
      ["welcome-line", "Shorten the welcome line", "P3", "open"],
      ["legacy-banner", "Remove the legacy banner", "P3", "decided"],
    ],
    [API]: [
      ["invoice-columns", "Add invoice number and date to the CSV export", "P2", "review"],
      ["rate-limit-headers", "Send rate limit headers on every response", "P2", "blocked"],
      ["payments-doc", "Document the payments webhook signature", "P2", "done"],
      ["readme-link", "Link the payments doc from the README", "P3", "open"],
    ],
  };
  for (const [project, list] of Object.entries(stores)) {
    const doc = { v: 1, tasks: [] };
    for (const [id, title, priority, status] of list) addTask(doc, { id, title, priority, status });
    writeStore(taskStoreFile(project, env), doc);
  }
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  const projectList = Object.entries(roots).map(([project, root]) => ({ root, project, url: fake.url, peers: PEERS }));
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify(projectList));
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ startPlace: "folder" }));
  const projects = loadProjects(env, { host: "operator" });
  const registryOf = project => join(projects.find(item => item.project === project).stateDir, project, "registry");
  const live = { pid: process.pid, pidStart: processStart(process.pid) };
  const now = Date.now();
  const at = minutes => now - minutes * 60_000;
  // A worktree on its own branch, with the edits committed there; the diff shows them against main.
  const worktree = (project, name, branch, edits = {}) => {
    const path = join(roots[project], ".claude", "worktrees", name);
    git(roots[project], ["worktree", "add", "-q", "-b", branch, path, "main"]);
    for (const [file, text] of Object.entries(edits)) { mkdirSync(join(path, file, ".."), { recursive: true }); writeFileSync(join(path, file), text); }
    if (Object.keys(edits).length) { git(path, ["add", "-A"]); git(path, ["commit", "-q", "-m", branch]); }
    return path;
  };
  const register = (project, peer, sessionId, fields) => {
    const id = peer + "#" + sessionLabel(sessionId);
    writeState(join(registryOf(project), id + ".json"), { id, sessionId, harness: peer, seenAt: now, ...fields, ...live });
    return id;
  };
  const checkout = worktree(PROJECT, "checkout-retry", "feat/checkout-retry", { "src/webhook.ts": "const wait = 1000 * 2 ** attempt;\nif (attempt >= 5) throw error;\nretry(wait);\n" });
  const settingsTree = worktree(PROJECT, "settings-polish", "fix/settings-polish", { "src/settings.tsx": "  padding: 16px;\n" });
  const onboardingTree = worktree(PROJECT, "onboarding", "copy/onboarding");
  const invoiceTree = worktree(API, "invoice-csv", "fix/invoice-csv", { "src/export/csv.ts": "export const columns = [\"number\", \"date\", \"total\"];\n" });
  const limitsTree = worktree(API, "rate-limit-headers", "fix/rate-limit-headers", { "src/api/limits.ts": "res.set(\"X-Limit\", limit);\nres.set(\"X-Reset\", reset);\n" });
  const docsTree = worktree(API, "payments-doc", "docs/payments-doc", { "docs/payments.md": "# Payments webhook\n\nThe signature check reads the signature header and allows five minutes of clock skew.\n" });
  const lead = register(PROJECT, "claude", LEAD, { cwd: checkout, model: "opus-5-5", identityName: "Checkout lead" });
  const helper = register(PROJECT, "codex", HELPER, { cwd: checkout, model: "gpt-5.5-codex", name: "Check error copy", parent: lead });
  const settings = register(PROJECT, "claude", SETTINGS, { cwd: settingsTree, model: "sonnet-5", identityName: "Settings" });
  const copy = register(PROJECT, "cursor", COPY, { cwd: onboardingTree, model: "deepseek-v41-flash-1017-high", identityName: "Copy review" });
  const exporter = register(API, "opencode", EXPORT, { cwd: invoiceTree, model: "opencode/deepseek-v4.1-flash-free", identityName: "Export columns" });
  const limits = register(API, "codex", LIMITS, { cwd: limitsTree, model: "gpt-5.5-codex", identityName: "Rate limit headers" });
  const docs = register(API, "claude", DOCS, { cwd: docsTree, model: "sonnet-5", identityName: "Payments docs" });
  const say = (address, event, when) => {
    const [peer, session] = address.split("#");
    const project = [lead, helper, settings, copy].includes(address) ? PROJECT : API;
    return fake.inject(activityTopic(project), buildActivity({ project, peer, session }, peer, event, new Date(when).toISOString()).message);
  };
  const tool = (address, name, callId, input, output, when) => say(address, { type: "tool_result", tool: name, callId, input, output }, when);
  // The agents message each other through send_to_peer, so the exchange reads as tool steps.
  const message = (from, to, text, callId, when) => tool(from, "send_to_peer", callId, { to: to.label, message: text }, "Sent to " + to.label, when);
  const label = { lead: "Checkout lead", helper: "Check error copy" };

  // Threads a1 and a2 use the same events as the thread feed; each assistant row is a text event.
  say(lead, { type: "prompt", input: "Retry failed webhook deliveries with exponential backoff, cap at five tries, and keep the original error in the log." }, at(4));
  say(lead, { type: "text", output: "I will change the retry loop in `src/webhook.ts`, then ask the copy agent to check the error text." }, at(3.8));
  tool(lead, "Edit", "e1", { file_path: "src/webhook.ts", old_string: "const wait = 1000;\nretry(wait);", new_string: "const wait = 1000 * 2 ** attempt;\nif (attempt >= 5) throw error;\nretry(wait);" }, "Edited src/webhook.ts", at(3.6));
  message(lead, { label: label.helper }, "Check the checkout error copy against the new five-try limit.", "m1", at(3.3));
  say(helper, { type: "text", output: "The copy is clear. One label says Retry, which should say Try again." }, at(3));
  message(helper, { label: label.lead }, "Copy: change the Retry label to Try again.", "m2", at(2.8));
  tool(lead, "Bash", "c1", { command: "npm test -- webhook" }, "12 passed, 0 failed", at(2.5));
  say(lead, { type: "text", output: "Retries back off and stop after **5 tries**. All 12 webhook tests pass. Changing the label next." }, at(2));

  say(settings, { type: "prompt", input: "Keep the save button visible on small phones and tighten the settings spacing." }, at(95));
  say(settings, { type: "text", output: "The save bar hides under the tab bar at 360 px. I will pin it and reduce the gaps." }, at(94));
  tool(settings, "Edit", "e2", { file_path: "src/settings.tsx", old_string: "padding: 24px;", new_string: "padding: 16px;" }, "Edited src/settings.tsx", at(93));
  tool(settings, "Bash", "c2", { command: "npm test -- settings" }, "8 passed, 0 failed", at(92));
  say(settings, { type: "text", output: "Save stays on screen at 360 px and the gaps are tighter. All 8 settings tests pass." }, at(91));
  say(settings, { type: "stop" }, at(90));

  say(copy, { type: "prompt", input: "Review the onboarding copy for clarity and tone." }, at(40));
  say(copy, { type: "text", output: "Two headings repeat the same promise. I will propose a shorter welcome line." }, at(38));
  tool(copy, "Read", "r1", { file_path: "src/onboarding.tsx" }, "Read 84 lines", at(37));
  say(copy, { type: "text", output: "The sign-up button label needs your choice before I change the page." }, at(35));

  say(exporter, { type: "prompt", input: "Add the invoice number and date columns to the CSV export." }, at(300));
  say(exporter, { type: "text", output: "The export builds rows in `src/export/csv.ts`. I will add two columns there." }, at(298));
  tool(exporter, "Edit", "e3", { file_path: "src/export/csv.ts", old_string: "const columns = [\"total\"];", new_string: "const columns = [\"number\", \"date\", \"total\"];" }, "Edited src/export/csv.ts", at(296));
  tool(exporter, "Bash", "c3", { command: "npm test -- csv" }, "5 passed, 0 failed", at(294));
  say(exporter, { type: "text", output: "Invoice number and date are in the export. Branch fix/invoice-csv is ready for review." }, at(292));
  say(exporter, { type: "stop" }, at(290));

  say(limits, { type: "prompt", input: "Send rate limit headers on every API response." }, at(180));
  say(limits, { type: "text", output: "The header middleware is in `src/api/limits.ts`. I will add the reset header." }, at(178));
  tool(limits, "Edit", "e4", { file_path: "src/api/limits.ts", old_string: "res.set(\"X-Limit\", limit);", new_string: "res.set(\"X-Limit\", limit);\nres.set(\"X-Reset\", reset);" }, "Edited src/api/limits.ts", at(176));
  tool(limits, "Bash", "c4", { command: "npm test -- limits" }, "1 failed, 6 passed: reset header is seconds, test expects a date", at(174));
  say(limits, { type: "text", output: "One test fails on the reset header format. I have not fixed it yet." }, at(172));
  say(limits, { type: "stop" }, at(170));

  say(docs, { type: "prompt", input: "Document the payments webhook signature check." }, at(26 * 60));
  tool(docs, "Write", "w1", { file_path: "docs/payments.md" }, "Wrote docs/payments.md", at(25 * 60 + 40));
  say(docs, { type: "text", output: "The signature check is documented in `docs/payments.md`, with the header name and the tolerance." }, at(25 * 60 + 30));
  say(docs, { type: "stop" }, at(25 * 60 + 20));

  // The approval waits in the broadcast topic until the operator answers it.
  fake.inject(broadcastTopic(PROJECT), JSON.stringify({ v: 1, kind: "approval", from: "claude", session: sessionLabel(LEAD), harness: "claude",
    id: APPROVAL_ID, tool: "Bash", summary: "git push -u origin checkout-retry", expiresAt: now + 600_000 }));
  // The question waits in the same topic until the operator replies with the button choice.
  fake.inject(broadcastTopic(PROJECT), JSON.stringify({ v: 1, kind: "question", from: "cursor", session: sessionLabel(COPY), harness: "cursor",
    id: QUESTION_ID, body: "Should the sign-up button say Start free or Create account?" }));

  const thread = (id, title, project, sessions, extra = {}) => ({ id, project, title, sessions, leadSession: sessions[0], status: "active",
    createdAt: at(7200), updatedAt: at(1), ...extra });
  const threads = [
    thread("th_00000000000000a1", "Checkout retry backoff", PROJECT, [lead, helper], { branch: "feat/checkout-retry", worktree: checkout, updatedAt: at(0.1) }),
    thread("th_00000000000000a2", "Settings page polish", PROJECT, [settings], { branch: "fix/settings-polish", worktree: settingsTree, updatedAt: at(90) }),
    thread("th_00000000000000a3", "Onboarding copy", PROJECT, [copy], { updatedAt: at(35) }),
    thread("th_00000000000000a4", "Invoice CSV columns", API, [exporter], { branch: "fix/invoice-csv", worktree: invoiceTree, updatedAt: at(290) }),
    thread("th_00000000000000a5", "Rate limit headers", API, [limits], { branch: "fix/rate-limit-headers", worktree: limitsTree, updatedAt: at(170) }),
    thread("th_00000000000000a6", "Payments webhook doc", API, [docs], { updatedAt: at(25 * 60 + 20) }),
  ];

  // Pull requests come from the forge through the prFlow seam; rows are built by the app's prRows.
  const pr = (number, title, branch, headSha, checks) => ({ number, title, url: `https://example.invalid/pull/${number}`, headRefName: branch,
    headRefOid: headSha, additions: 42, deletions: 9, state: "OPEN", statusCheckRollup: checks });
  const ok = name => ({ name, status: "COMPLETED", conclusion: "SUCCESS", workflowName: "ci" });
  const failing = name => ({ name, status: "COMPLETED", conclusion: "FAILURE", workflowName: "ci" });
  const reviewed = (id, branch, commit) => ({ id, risk: "low", review: { branch, commit, decision: { action: "accept" } } });
  const prsOf = {
    [PROJECT]: { list: [pr(41, "Keep save visible at 360 px", "fix/settings-polish", SHA.settings, [ok("test"), ok("lint")])],
      tasks: [reviewed("settings-save", "fix/settings-polish", SHA.settings)] },
    [API]: { list: [pr(17, "Add invoice number and date to CSV", "fix/invoice-csv", SHA.invoice, [ok("test"), ok("lint")]),
      pr(18, "Send rate limit headers", "fix/rate-limit-headers", SHA.limits, [failing("test"), ok("lint")])],
      tasks: [reviewed("invoice-columns", "fix/invoice-csv", SHA.invoice)] },
  };
  const rowsOf = project => prRows(prsOf[project].list, prsOf[project].tasks, false).map(row => ({ ...row, project, repo: `example/${project}` }));
  const prFlow = {
    flow: async () => ({ prs: [...rowsOf(PROJECT), ...rowsOf(API)], collisions: { pairs: [], mergeOrder: null } }),
    projects: async list => {
      const names = list.map(item => item.project).filter(name => prsOf[name]);
      return { repos: names.map(project => ({ project, repo: `example/${project}`, base: "main" })), prs: names.flatMap(rowsOf) };
    },
    diff: async () => ({ files: [] }),
    approveAndLand: async () => ({ status: "refused", reason: "The demo sends nothing" }),
  };
  const ui = installUi(createUi({ projects, env, models: fixtureModels, hasDraft: async () => false, threadClient: () => memoryThreads(threads),
    control: async () => ({ status: "requested" }), prFlow, projectsNow: () => loadProjects(env, { host: "operator" }) }));
  const next = createRequire(import.meta.url)("next");
  const app = next({ dir: fileURLToPath(new URL("../../web", import.meta.url)), dev: false, hostname: "127.0.0.1" });
  await app.prepare();
  const server = createServer(app.getRequestHandler()).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`, root: roots[PROJECT], recordedAt: now,
    async close() {
      server.closeAllConnections();
      server.close();
      await ui.close();
      await app.close();
      await fake.close();
    },
  };
}

/** Thread store held in memory: the fixture's threads, read-only. */
function memoryThreads(list) {
  const find = id => list.find(item => item.id === id) || list[0];
  return {
    list: async () => list, sync: async () => ({}), get: async id => find(id), create: async () => list[0], update: async id => find(id),
    moveSession: async id => find(id), attachPr: async id => find(id), detachPr: async id => find(id),
    channel: async id => {
      const item = find(id);
      return { thread: { id: item.id, project: item.project, title: item.title, leadSession: item.leadSession || null },
        sessions: (item.sessions || []).map(session => ({ session, member: true, listening: null })) };
    },
    setListening: async (id, session, on) => ({ thread: id, session, listening: on }),
    messages: async id => ({ events: find(id)?.events || [], more: false }),
    listeners: async () => [],
  };
}
