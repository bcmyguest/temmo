#!/usr/bin/env node
/**
 * Puts helper threads opened before the cross-project rule under their parent's thread (docs/threads.md "Backfill").
 * With --close it closes the threads that were finished before they closed by themselves (tools/backfill-closing.mjs).
 * A dry run unless --apply or --undo is given, and it prints counts only. Both parts keep their undo in one file.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadProjects, stateDir } from "../lib/config.ts";
import { pgUrl } from "../lib/postgres.ts";
import { listOwned, listSessions } from "../lib/sessions/registry.ts";
import { readJson, writeJson } from "../lib/store.ts";
import { threadClient } from "../lib/thread-routes.ts";
import { threadSessionsOf } from "../lib/threads.ts";
import { closeBacklog, closingBacklog, closingCounts, reopenRun } from "./backfill-closing.mjs";

const USAGE = "usage: node tools/backfill-thread-parents.mjs [--close] [--apply | --undo]";

export const stateFile = env => join(stateDir(env), "thread-backfill.json");

/** Each session's parent address by project, null for a session a person started; from the records on disk. */
export function parentRecords(projects) {
  return new Map(projects.map(cfg => {
    const sessions = threadSessionsOf({ sessions: listSessions(cfg), owned: listOwned(cfg), root: cfg.root });
    return [cfg.project, new Map(sessions.map(session => [session.address, session.parent]))];
  }));
}

/** The thread a parent session works in: its own project's first, else its newest in another. */
function threadOfParent(members, project, parent) {
  const own = members.filter(row => row.session === parent);
  const newest = own.filter(row => row.project !== project).sort((a, b) => b.joinedAt - a.joinedAt || a.thread.localeCompare(b.thread))[0];
  return (own.find(row => row.project === project) ?? newest)?.thread;
}

/** The parent each top-level thread gets, and how many threads stay for each reason. */
export function backfillPlan({ threads, members, records }) {
  const parentOf = new Map(threads.map(thread => [thread.id, thread.parent]));
  const set = [];
  const kept = {};
  const keep = reason => { kept[reason] = (kept[reason] ?? 0) + 1; };
  for (const thread of threads) {
    const inside = members.filter(row => row.thread === thread.id).sort((a, b) => a.joinedAt - b.joinedAt || a.session.localeCompare(b.session));
    const parents = inside.map(row => records.get(thread.project)?.get(row.session));
    if (thread.parent) { keep("already under a parent"); continue; }
    if (thread.pinned) { keep("pinned"); continue; }
    if (thread.titleSource === "operator") { keep("named by the operator"); continue; }
    if (!inside.length) { keep("no session"); continue; }
    if (parents.includes(null)) { keep("a session without a parent"); continue; }
    if (parents.includes(undefined)) { keep("a session whose record is gone"); continue; }
    const to = threadOfParent(members, thread.project, parents[0]);
    if (!to) { keep("the parent has no thread"); continue; }
    let above = to;
    while (above && above !== thread.id) above = parentOf.get(above);
    if (above) { keep("the parent is this thread or below it"); continue; }
    parentOf.set(thread.id, to);
    set.push({ id: thread.id, from: null, to });
  }
  return { set, kept };
}

async function readStore(db, schema) {
  const threads = await db.query(`SELECT id, project, parent_thread_id, pinned, title_source FROM ${schema}.threads ORDER BY created_at, id`);
  const members = await db.query(`SELECT project, session, thread_id, joined_at FROM ${schema}.thread_sessions`);
  return {
    threads: threads.rows.map(row => ({ id: row.id, project: row.project, parent: row.parent_thread_id, pinned: row.pinned, titleSource: row.title_source })),
    members: members.rows.map(row => ({ project: row.project, session: row.session, thread: row.thread_id, joinedAt: Number(row.joined_at) })),
  };
}

async function inTransaction(db, mode, work) {
  await db.query(`BEGIN ${mode}`);
  try {
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

const moved = (set, threads) => {
  const project = new Map(threads.map(thread => [thread.id, thread.project]));
  const across = set.filter(item => project.get(item.id) !== project.get(item.to)).length;
  return { threads: set.length, "across projects": across, "same project": set.length - across };
};

/** Plans, and with `apply` writes, the missing parents. The previous parents reach the state file before the store changes. */
export async function backfill(db, { records, file, schema = "bus", apply = false }) {
  return inTransaction(db, apply ? "ISOLATION LEVEL REPEATABLE READ" : "ISOLATION LEVEL REPEATABLE READ READ ONLY", async () => {
    const store = await readStore(db, schema);
    const { set, kept } = backfillPlan({ ...store, records });
    if (apply && set.length) {
      const saved = readJson(file);
      writeJson(file, { ...saved, parents: { ...saved?.parents, ...Object.fromEntries(set.map(({ id, from, to }) => [id, { from, to }])) } });
      for (const { id, to } of set) await db.query(`UPDATE ${schema}.threads SET parent_thread_id = $2 WHERE id = $1 AND parent_thread_id IS NULL`, [id, to]);
    }
    return { [apply ? "moved" : "would move"]: moved(set, store.threads), kept };
  });
}

/** Restores the recorded parents; a thread whose parent changed since keeps it. */
export async function undo(db, { file, schema = "bus" }) {
  const entries = Object.entries(readJson(file)?.parents ?? {});
  const restored = await inTransaction(db, "", async () => {
    let count = 0;
    for (const [id, { from, to }] of entries) {
      const { rowCount } = await db.query(`UPDATE ${schema}.threads SET parent_thread_id = $2 WHERE id = $1 AND parent_thread_id = $3`, [id, from, to]);
      count += rowCount;
    }
    return count;
  });
  if (entries.length) writeJson(file, { ...readJson(file), parents: {} });
  return { restored, "changed since": entries.length - restored };
}

/** The closing part: the counts of a dry run, or what one run closed or reopened. */
async function closing(db, projects, { file, apply, undone }) {
  const clients = new Map(projects.map(cfg => [cfg.project, threadClient(cfg)]));
  const clientOf = project => clients.get(project) ?? (() => { throw new Error("a recorded project is no longer registered here"); })();
  if (undone) return reopenRun({ file, clientOf });
  // Planning gets the list alone, so a dry run has no way to write.
  const plan = await closingBacklog(projects, { db, clientOf: cfg => ({ list: clientOf(cfg.project).list }) });
  return { [apply ? "to close" : "would close"]: closingCounts(plan), ...(apply ? await closeBacklog(plan.close, { file, clientOf }) : {}) };
}

async function main() {
  const { values } = parseArgs({ options: { close: { type: "boolean" }, apply: { type: "boolean" }, undo: { type: "boolean" } } });
  if (values.apply && values.undo) throw new Error(USAGE);
  const projects = loadProjects(process.env, { host: "operator" });
  if (!projects.length) throw new Error("no project is registered here, so no session's parent can be read");
  const { default: pg } = await import("pg");
  const db = new pg.Client({ connectionString: pgUrl(process.env), application_name: "temmo-backfill" });
  await db.connect();
  try {
    const file = stateFile(process.env);
    const result = values.close ? await closing(db, projects, { file, apply: values.apply, undone: values.undo })
      : values.undo ? await undo(db, { file }) : await backfill(db, { file, records: parentRecords(projects), apply: values.apply });
    console.log(JSON.stringify(result, null, 2));
    if (!values.apply && !values.undo) console.log("Dry run: nothing changed. --apply writes, --undo restores.");
  } finally {
    await db.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
