/**
 * Closes the threads that were finished before they closed by themselves (docs/threads.md "Backfill"), for
 * tools/backfill-thread-parents.mjs --close. The rules are the server's and the runner's own, without their moment.
 */
import { DAY_MS, archiveIdleDays } from "../lib/archive-idle.ts";
import { helpedThreads, sweepProject } from "../lib/archive-idle-sweep.ts";
import { HOLDS } from "../lib/closing-hold.ts";
import { activityTopic, broadcastTopic, stateDir } from "../lib/config.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { parseQuestionText } from "../lib/questions.ts";
import { listRuns } from "../lib/pattern-runs.ts";
import { runWaitingSessions } from "../lib/run-terminal.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { readJson, writeJson } from "../lib/store.ts";
import { openTasks } from "../lib/tasks.ts";
import { closedByItself } from "../lib/thread-closing.ts";
import { newestSeen, seenFile } from "../lib/thread-seen.ts";
import { outcomes } from "../web/server/decisions.ts";
import { closingPlan, listPrs, listTrees, newlyFound } from "../web/server/thread-closing.ts";
import { watchFile, watchedIn } from "../web/server/thread-watch.ts";

// The most GitHub's search returns; the server's pass reads the newest 100.
const PR_LIMIT = 1000;
// What the UI server keeps of a topic (web/server/hub.ts HISTORY_LIMIT).
const HISTORY = 500;

/** The addresses with a question or permission prompt still open among a project's broadcast events. */
export function waitingFrom(events, now) {
  const { ends, replies } = outcomes(events);
  const asks = [], posted = new Map();
  for (const event of events) {
    const e = parseEnvelope(event.message);
    const at = Number(event.time);
    if (e?.kind === "msg") posted.set(`${e.from}#${e.session}`, at);
    if (e?.kind === "approval" && !(e.expiresAt < now)) asks.push({ id: e.id, from: `${e.from}#${e.session}`, at });
    const question = !e || e.kind === "question" ? parseQuestionText(e || event.message) : null;
    if (question) asks.push({ id: question.id, from: question.sender, at });
  }
  // A sender that posted after its prompt moved on: it was answered elsewhere.
  return asks.filter(ask => !ends.has(ask.id) && !replies.has(ask.id) && !(posted.get(ask.from) > ask.at)).map(ask => ask.from);
}

/** One project as the server's closing pass reads it, from the bus, the store and the records on disk. */
async function readProject(cfg, { db, env, now, clientOf, schema }) {
  const events = async topic => (await db.query(`SELECT * FROM (SELECT id, time, title, message FROM ${schema}.events WHERE topic = $1 ORDER BY id DESC LIMIT ${HISTORY}) e ORDER BY id`, [topic])).rows;
  const listed = await clientOf(cfg).list(cfg.project, { archived: true });
  const posts = await db.query(`SELECT DISTINCT ON (thread_id) thread_id, time, message FROM ${schema}.events WHERE thread_id = ANY($1) ORDER BY thread_id, id DESC`, [listed.map(thread => thread.id)]);
  const post = new Map(posts.rows.map(row => [row.thread_id, { at: Number(row.time) * 1000, own: parseEnvelope(row.message)?.from === "operator" }]));
  const active = new Map();
  for (const event of await events(activityTopic(cfg.project))) {
    const e = parseEnvelope(event.message);
    if (e?.kind === "activity") active.set(`${e.from}#${e.session}`, Number(event.time) * 1000);
  }
  const seen = newestSeen(seenFile(cfg.stateDir || stateDir(env), cfg.project));
  const sessions = listSessions(cfg), runs = listRuns(cfg);
  const questions = openTasks(cfg.project, env).list().filter(task => task.question && !task.question.answer && task.status !== "done");
  const asking = [...waitingFrom(await events(broadcastTopic(cfg.project)), now), ...runWaitingSessions(cfg.stateDir || stateDir(env), cfg.project)];
  // A session whose record is gone still holds its thread with what it said last or asks.
  const known = new Set(sessions.map(session => session.id));
  const gone = [...new Set([...active.keys(), ...asking])].filter(id => !known.has(id)).map(id => ({ id, online: false }));
  return {
    project: cfg.project, root: cfg.root || "", client: {}, refresh: async () => {},
    threads: listed.map(thread => ({ ...thread, seenAt: seen.get(thread.id) ?? null, lastPostAt: post.get(thread.id)?.own ? null : post.get(thread.id)?.at ?? null, ownPostAt: post.get(thread.id)?.own ? post.get(thread.id).at : null })),
    agents: [...sessions, ...gone].map(session => ({ ...session, lastActivityAt: active.get(session.id) ?? 0 })),
    items: [...asking.map(from => ({ kind: "Question", from })), ...questions.map(task => ({ kind: "TaskQuestion", from: String(task.question.by || ""), owner: task.owner }))],
    branches: cfg.root ? await listTrees(cfg.root).catch(() => new Map()) : new Map(), folders: new Map(sessions.map(session => [session.id, String(session.cwd || "")])),
    liveRuns: new Set(runs.filter(run => ["running", "suspended"].includes(run.status)).map(run => String(run.id))),
    watched: watchedIn(watchFile(stateDir(env)), cfg.project),
  };
}

/** The project with its found pull requests on its threads, as the pass would record them; nothing is written. */
function withFound(item, found) {
  const threads = new Map(item.threads.map(thread => [thread.id, thread]));
  for (const { thread: { id }, pr, state } of newlyFound(item, found)) {
    const thread = threads.get(id), known = (thread.prs || []).some(old => old.number === pr.number);
    const prs = [...(thread.prs || []).filter(old => old.number !== pr.number), { number: pr.number, url: pr.url, state }];
    threads.set(id, { ...thread, prs, closedReason: known ? thread.closedReason : null });
  }
  return { ...item, threads: [...threads.values()] };
}

/** Every thread that is finished now: close with its reason, held with what holds it, unread the projects gh cannot read. */
export async function closingBacklog(projects, { db, env = process.env, now = Date.now(), clientOf, prs = root => listPrs(root, PR_LIMIT), schema = "bus" }) {
  const read = [], unread = [];
  for (const cfg of projects) {
    const item = await readProject(cfg, { db, env, now, clientOf, schema });
    const found = item.root && item.threads.some(thread => thread.status !== "archived") ? await prs(item.root).catch(() => { unread.push(cfg.project); return []; }) : [];
    read.push(withFound(item, found));
  }
  const threadOf = new Map(read.flatMap(item => item.threads.map(thread => [thread.id, { ...thread, project: item.project }])));
  const plan = closingPlan(read, now);
  const row = (id, reason) => ({ id, project: threadOf.get(id).project, reason, updatedAt: threadOf.get(id).updatedAt });
  const close = new Map(plan.close.map(thread => [thread.id, row(thread.id, "merged")]));
  const held = new Map(plan.held.map(({ thread, hold }) => [thread.id, { id: thread.id, project: threadOf.get(thread.id).project, hold }]));
  const helped = archiveIdleDays(env) * DAY_MS ? helpedThreads(() => projects, { env, now, deps: { client: clientOf } }) : undefined;
  for (const cfg of projects) {
    const swept = await sweepProject(cfg, { env, now, deps: { dryRun: true, client: clientOf, helped, newest: async (_cfg, id) => {
      const thread = threadOf.get(id);
      return thread?.ownPostAt ? { at: thread.ownPostAt, own: true } : { at: thread?.lastPostAt ?? 0, own: false };
    } } });
    for (const { id, hold } of swept?.held ?? []) if (!held.has(id)) held.set(id, { id, project: cfg.project, hold });
    for (const { id } of swept?.archived ?? []) if (threadOf.has(id) && !close.has(id) && !held.has(id)) close.set(id, row(id, "quiet"));
  }
  return { close: [...close.values()], held: [...held.values()], unread };
}

/** The backlog as counts, in total and per project. */
export function closingCounts({ close, held, unread }) {
  const empty = () => ({ merged: 0, quiet: 0, held: Object.fromEntries(HOLDS.map(hold => [hold, 0])) });
  const total = empty(), projects = {};
  for (const { project, reason, hold } of [...close, ...held]) {
    for (const counts of [total, projects[project] ??= empty()]) reason ? counts[reason]++ : counts.held[hold]++;
  }
  return { total, projects, ...(unread.length ? { "pull requests not read": unread } : {}) };
}

const runsIn = file => readJson(file)?.closed ?? [];
const saveRuns = (file, closed) => writeJson(file, { ...readJson(file), closed });

/** Closes these threads as one run, each written to the file before it closes; one that changed since the plan stays. */
export async function closeBacklog(items, { file, clientOf, now = Date.now() }) {
  const earlier = runsIn(file), threads = [];
  for (const item of items) {
    const client = clientOf(item.project), thread = await client.get(item.id);
    if (thread.status === "archived" || (item.updatedAt !== undefined && thread.updatedAt !== item.updatedAt)) continue;
    const entry = { id: item.id, project: item.project, status: thread.status };
    threads.push(entry);
    saveRuns(file, [...earlier, { at: now, threads }]);
    const closed = await client.update(item.id, { status: "archived", closedReason: item.reason });
    entry.updatedAt = closed.updatedAt;
    saveRuns(file, [...earlier, { at: now, threads }]);
    if (closed.closedReason !== item.reason) throw new Error("an older bus is running, which keeps no closing reason: deploy first, then --close --undo and run again");
  }
  return { closed: threads.length, "changed meanwhile": items.length - threads.length };
}

/** Reopens what the last run closed; a thread that changed since stays. The run leaves the file once all of it is done. */
export async function reopenRun({ file, clientOf }) {
  const runs = runsIn(file), last = runs.at(-1);
  if (!last) return { reopened: 0, "changed since": 0 };
  let reopened = 0;
  for (const { id, project, status, updatedAt } of last.threads) {
    const client = clientOf(project);
    const thread = await client.get(id).catch(error => { if (error.status === 404) return null; throw error; });
    // Without a stamp the run was cut at this thread, and only its reason tells who closed it.
    if (!thread || (updatedAt === undefined ? !closedByItself(thread) : thread.status !== "archived" || thread.updatedAt !== updatedAt)) continue;
    await client.update(id, { status });
    reopened++;
  }
  saveRuns(file, runs.slice(0, -1));
  return { reopened, "changed since": last.threads.length - reopened };
}
