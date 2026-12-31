// The demo's task lists and pull requests. Owners, branches and commits are those of the running agents and their worktrees.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { API, PROJECT } from "./checkouts.mjs";

const HOUR = 60;
const PRS = {
  [PROJECT]: [{ number: 41, title: "Keep Save on screen at 360 px", tree: "settings", checks: ["test", "lint"], failing: [] }],
  [API]: [
    { number: 17, title: "Add invoice number and date to the CSV export", tree: "invoice", checks: ["test", "lint"], failing: [] },
    { number: 18, title: "Send the remaining quota and the reset time", tree: "limits", checks: ["test", "lint"], failing: ["test"] },
  ],
};
// Unresolved review comments per PR: [author, file, line, text, minutes ago].
const COMMENTS = {
  41: [["pier-review", "src/settings/page.css", 2, "Does the bar still clear the home indicator on a phone without buttons?", 70]],
  17: [],
  18: [["dockside-dev", "src/api/limits.ts", 4, "Please name the unit in the docs: seconds until the reset, not a date.", 45]],
};

// [id, title, priority, status, {detail, owner, tree, accepted, risk, question, waitsOn, notes: [[minutes ago, agent or name, text]], now: [minutes ago, the owner's line]}]
const TASKS = {
  [PROJECT]: [
    ["retry-cap", "Cap webhook retries at five tries", "P1", "building", { owner: "lead", detail: "Wait longer after each failed delivery, stop after five tries and keep the event for a manual resend.",
      notes: [[34, "lead", "Retries back off; 12 webhook tests pass"], [2.4, "lead", "31 checkout tests pass; waiting for approval to push"]], now: [2.3, "waiting for approval to push the branch"] }],
    ["welcome-copy", "Shorten the welcome screen", "P2", "building", { owner: "copy", detail: "A new seller should know what to do within five seconds.",
      notes: [[48, "copy", "New heading and line are in; the button label needs a choice"]], now: [40.8, "waiting for the button label"] }],
    ["settings-save", "Keep Save on screen at 360 px", "P2", "review", { owner: "settings", detail: "The tab bar covers the save bar on small phones.", tree: "settings", accepted: 80, risk: "low", checks: "8 passed, 0 failed",
      question: pr => ({ by: "merge-sweep", text: `Merge #41 (${pr})? It changes the layout of every settings page.`, options: ["Merge", "Hold"] }),
      notes: [[82, "settings", "#41 is open and both checks pass"]] }],
    ["empty-cart", "Show saved items in an empty cart", "P2", "decided", { detail: "An empty cart shows a blank page today." }],
    ["receipt-print", "Print a receipt on one page", "P3", "decided", { detail: "Long orders spill the total onto a second page." }],
    ["legacy-banner", "Remove the old holiday banner", "P3", "decided", {}],
    ["gift-notes", "Let buyers add a gift note", "P3", "open", { detail: "Asked for by three sellers." }],
    ["address-form", "Fill the city from the postcode", "P2", "done", { notes: [[3 * HOUR, "merge-sweep", "merged #40 at 5d1e0c7"]] }],
    ["settings-groups", "Group the notification switches", "P3", "done", { owner: "spacing", notes: [[320, "merge-sweep", "merged #38 at 2b7f60d"]] }],
    ["photo-crop", "Crop product photos to a square", "P3", "done", { notes: [[1.4 * HOUR, "merge-sweep", "merged #39 at 8a42f1b"]] }],
    ["slow-search", "Make product search answer in 200 ms", "P1", "done", { notes: [[50 * HOUR, "merge-sweep", "merged #37 at c09b3e6"]] }],
  ],
  [API]: [
    ["rate-limit-headers", "Send rate limit headers on every response", "P1", "building", { owner: "limits", detail: "Clients should see the limit, what is left and when it resets.",
      notes: [[58, "limits", "Three headers sent; one test expects a date"], [9, "limits", "Tests moved to seconds; the whole suite is running"]], now: [3, "running the API suite, 212 of 340 tests passed"] }],
    ["invoice-columns", "Add the invoice number and date to the CSV export", "P2", "done", { owner: "exporter", tree: "invoice", accepted: 260, risk: "low", checks: "6 passed, 0 failed",
      notes: [[267, "exporter", "#17 is open with both checks green"]] }],
    ["limits-doc", "Document the rate limit headers", "P2", "blocked", { owner: "docs", waitsOn: "rate-limit-headers", notes: [[57, "docs", "Starts when the headers land"]] }],
    ["refund-webhook", "Send a webhook when a refund settles", "P2", "decided", { detail: "Sellers ask support whether a refund arrived." }],
    ["order-search", "Search orders by customer email", "P3", "decided", {}],
    ["export-zip", "Zip exports larger than 5 MB", "P3", "open", {}],
    ["payments-doc", "Document the payments webhook signature", "P2", "done", { notes: [[1286, "merge-sweep", "merged #16 at 71f0a9d"]] }],
    ["order-totals", "Round order totals the way the bank does", "P1", "done", { notes: [[2 * HOUR, "merge-sweep", "merged #15 at e3b86c2"]] }],
  ],
};

/** Writes each project's task store; address maps an agent key to its session address, at maps minutes ago to epoch ms. */
export async function writeTasks({ env, address, trees, at }) {
  const { addProgress, addTask, blockTask, ownTask, reviewPacket, submitReview, taskStoreFile, writeStore } = await import("../../lib/tasks.ts");
  // A task landed "today" stays on today's list when the build runs just after midnight.
  const midnight = new Date(at(0)).setHours(0, 0, 0, 0);
  const when = minutes => (minutes < 6 * HOUR ? Math.max(at(minutes), midnight) : at(minutes));
  const docs = {};
  for (const [project, list] of Object.entries(TASKS)) {
    const doc = docs[project] = { v: 1, tasks: [] };
    for (const [id, title, priority, status, more] of list) {
      addTask(doc, { id, title, priority, status, detail: more.detail }, at(30 * HOUR));
      if (more.owner) ownTask(doc, id, address[more.owner], at(30 * HOUR));
      if (more.tree) {
        const { commit, base, branch, numstat } = trees[more.tree];
        const task = submitReview(doc, id, reviewPacket({ commit, base, branch, numstat, criteria: more.detail ?? title, check: { code: 0, text: more.checks }, submission: id + "-1", at: at(more.accepted + 1) }), at(more.accepted + 1));
        task.review.decision = { action: "accept", at: at(more.accepted), by: "operator" };
        Object.assign(task, { status, risk: more.risk });
        if (more.question) task.question = { ...more.question(commit.slice(0, 7)), at: at(more.accepted - 1) };
      }
      for (const [minutes, by, text] of more.notes ?? []) addProgress(doc, id, { by: address[by] ?? by, text }, when(minutes));
      if (more.now) doc.tasks.find(task => task.id === id).now = { line: { by: address[more.owner], at: at(more.now[0]), text: more.now[1] } };
    }
    for (const [id, , , , more] of list) if (more.waitsOn) blockTask(doc, id, more.waitsOn, at(57));
    writeStore(taskStoreFile(project, env), doc);
  }
  return docs;
}

/** The prFlow seam: the app's own rows over the invented pull requests, with auto-merge on. */
export async function pullRequests({ docs, trees }) {
  const { diffFiles, prRows } = await import("../../lib/pr-flow.ts");
  const forgePr = ({ number, title, tree, checks, failing }) => {
    const { branch, commit, numstat } = trees[tree];
    const counts = numstat.split("\n").map(line => line.split("\t").map(Number));
    return { number, title, url: prUrl(trees[tree].project, number), headRefName: branch, headRefOid: commit, state: "OPEN",
      additions: counts.reduce((sum, row) => sum + row[0], 0), deletions: counts.reduce((sum, row) => sum + row[1], 0),
      statusCheckRollup: checks.map(name => ({ name, status: "COMPLETED", conclusion: failing.includes(name) ? "FAILURE" : "SUCCESS", workflowName: "ci" })) };
  };
  const rowsOf = project => prRows(PRS[project].map(forgePr), docs[project].tasks, true).map(row => ({ ...row, project, repo: `example/${project}` }));
  const treeOf = number => trees[Object.values(PRS).flat().find(pr => pr.number === number).tree];
  return {
    flow: async () => ({ prs: Object.keys(PRS).flatMap(rowsOf), collisions: { pairs: [], mergeOrder: null } }),
    projects: async list => {
      const names = list.map(item => item.project).filter(name => PRS[name]);
      return { repos: names.map(project => ({ project, repo: `example/${project}`, base: "main" })), prs: names.flatMap(rowsOf) };
    },
    merged: async cwd => ({ capped: false, prs: docs[basename(cwd)].tasks.flatMap(({ title, progress = [] }) => progress.flatMap(({ text, at }) => {
      const number = /^merged #(\d+) at /.exec(text)?.[1];
      return number ? [{ number: Number(number), title, at }] : [];
    })) }),
    diff: async number => diffFiles(treeOf(number).patch),
    approveAndLand: async () => ({ status: "refused", reason: "The demo sends nothing" }),
  };
}

export const prUrl = (project, number) => `https://github.com/example/${project}/pull/${number}`;

/** Writes a gh that answers only from the invented review comments, so the build never reaches the network, into dir/bin. */
export function fakeGh(dir, at) {
  const page = { hasNextPage: false };
  const answers = Object.fromEntries(Object.entries(COMMENTS).map(([number, list]) => [number, { data: { repository: { pullRequest: { state: "OPEN", reviewThreads: { pageInfo: page,
    nodes: list.map(([login, path, line, body, minutes], index) => ({ isResolved: false, isOutdated: false, path, line, startLine: null, originalLine: line, originalStartLine: null, diffSide: "RIGHT",
      comments: { pageInfo: page, nodes: [{ id: `RC_${number}_${index}`, url: `https://github.com/example/harbor/pull/${number}#r${index}`, body, createdAt: new Date(at(minutes)).toISOString(), isMinimized: false,
        state: "SUBMITTED", author: { login, __typename: "User" } }] } })) } } } } }]));
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
const number = /^number=(\\d+)$/.exec(args.find(arg => arg.startsWith("number=")) ?? "")?.[1];
if (args.some(arg => arg.endsWith("/permission"))) console.log("write");
else if (number) console.log(JSON.stringify(${JSON.stringify(answers)}[number]));
else { console.error("not in the demo"); process.exit(1); }
`;
  executable(dir, "gh", script);
}

/** Writes stand-ins for the agents' CLIs and OpenShell, all signed in and up, so New thread offers every sample agent and the sandbox. */
export function fakeAgents(dir) {
  for (const name of ["claude", "codex", "cursor-agent", "opencode"]) executable(dir, name, "#!/bin/sh\necho '{\"loggedIn\":true}'\n");
  executable(dir, "openshell", "#!/bin/sh\nexit 0\n");
}

function executable(dir, name, script) {
  const file = join(dir, "bin", name);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(file, script);
  chmodSync(file, 0o755);
}
