// The message search index: a worker thread, so neither indexing nor a query runs on the server's event loop.
// It reads the UI's event history and keeps a full-text copy of the messages beside it. The file is a cache:
// deleting it, or changing what INDEX_VERSION names, rebuilds it from the history.
import { closeSync, openSync, rmSync, statSync } from "node:fs";
import { basename, dirname, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { projectEvent, readWireRecord } from "../../lib/agui.ts";
import { stripControl } from "../../lib/format.ts";
import { operatorPrompt } from "../../lib/machine-prompt.ts";
import { TOPIC_PREFIX } from "../../lib/names.ts";
import { readReply } from "../../lib/operator.ts";
import { parseQuestionText } from "../../lib/questions.ts";
import { maskCredentials, maskSecrets, redactSecrets } from "../../lib/redact.ts";
import { ECHO_WINDOW_S } from "../lib/operator-messages.js";
import { ftsQuery, snippetParts, type SearchRequest } from "./search.ts";

const INDEX_VERSION = "1";
// Rows per read: the history's writer waits while a read holds its lock, so each read stays short.
const BATCH = 200;
// Between batches the history's writer gets the lock and the disk to itself: without the pause its writes took up to 2 s.
const PAUSE_MS = 50;
const IDLE_MS = 2000;
// New events after which the history's write-ahead log is moved into its file here, where the wait for the disk holds up nobody.
const CHECKPOINT_EVENTS = 1000;
// Rows indexed again at a start: a power cut can take the history's newest rows, and others then get their numbers.
const REINDEX = 1000;
// A write that fails, as on a full disk, waits four times longer after each failure, up to this.
const RETRY_MAX_MS = 5 * 60_000;
// Another server on the same state directory holds the index's lock only for one batch.
const LOCK_MS = 500;
const SQLITE_CORRUPT = 11, SQLITE_NOTADB = 26;
const HITS = 50;
// Messages shown on each side of an opened one.
const AROUND = 40;
const SNIPPET_WORDS = 24;
// Row keys sort by time first, so the newest matches come straight off the index.
const SECOND = 1_000_000;
const TOPIC = new RegExp(`^${TOPIC_PREFIX}(.+?)--(?:(activity)|to--(.+)|th-([a-f0-9]{16}))$`);

// oxlint-disable-next-line typescript/no-explicit-any -- events are JSON from the bus
type Json = any;
/** One indexed message. session: the agent whose chat it belongs to; shared: posted to the whole project; bus 0: read from an agent's activity. */
type Row = { id: string; thread: string; session: string; shared: 0 | 1; bus: 0 | 1; sender: string; recipient: string; question: string; body: string };

const { source, file, seeds, stamp } = workerData as { source: string; file: string; seeds: string[]; stamp: string };
let reading: ReturnType<typeof openSource> | null = null;
let opened: ReturnType<typeof prepareIndex> | null = null;
let checkpointedAt = 0;
let retryAt = 0;
let retryMs = IDLE_MS;
// A prompt or final text already sent over the bus with the same words shows once, as in the chat.
const NOT_ECHO = `NOT (m.bus = 0 AND EXISTS (SELECT 1 FROM messages s WHERE s.bus = 1 AND s.project = m.project
  AND s.time BETWEEN m.time - ${ECHO_WINDOW_S} AND m.time + ${ECHO_WINDOW_S}
  AND s.session IN (m.session, '') AND s.body = m.body AND (s.sender = m.sender OR s.sender = 'operator' AND m.sender = 'operator')))`;

const message = (parsed: Partial<Row>): Row => ({ id: "", thread: "", session: "", shared: 0, bus: 1, sender: "", recipient: "", question: "", body: "", ...parsed });
const addressOf = (name: string, session: unknown) => session ? `${name}#${session}` : name;
const sessionOf = (address: string) => address.includes("#") ? address : "";
const mask = (text: string) => maskSecrets(maskCredentials(redactSecrets(stripControl(text), seeds)), []).trim();

/** The history's statements. Preparing them reads the file, so a lock held on it throws here. */
function openSource() {
  const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  try {
    return {
      readEvents: db.prepare("SELECT rowid AS seq, topic, time, payload FROM events WHERE rowid > ? ORDER BY rowid LIMIT ?"),
      lastEvent: db.prepare("SELECT COALESCE(MAX(rowid), 0) AS seq FROM events"),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Runs work on the index. A damaged file is deleted and rebuilt, since the history holds all of it; any other error leaves it alone. */
function withIndex<T>(work: () => T): T {
  // Outside the try: a damaged history is no reason to delete the index.
  reading ??= openSource();
  try {
    opened ??= prepareIndex();
    return work();
  } catch (error) {
    if (![SQLITE_CORRUPT, SQLITE_NOTADB].includes(Number((error as Json).errcode) & 0xff)) throw error;
    opened?.db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
    opened = prepareIndex();
    return work();
  }
}

function fromHistory() {
  if (!reading) throw new Error("the history is not open");
  return reading;
}

function current() {
  if (!opened) throw new Error("the search index is not open");
  return opened;
}

function prepareIndex() {
  closeSync(openSync(file, "a", 0o600));
  const db = new DatabaseSync(file, { timeout: LOCK_MS });
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;");
    const version = `${INDEX_VERSION}:${stamp}:${statSync(source).ino}`;
    const meta = db.prepare("SELECT value FROM meta WHERE key = ?");
    const behind = Number(fromHistory().lastEvent.get()?.seq) < Number(meta.get("cursor")?.value ?? 0);
    if (meta.get("version")?.value !== version || behind) {
      db.exec(`
        BEGIN IMMEDIATE;
        DROP TABLE IF EXISTS words; DROP TABLE IF EXISTS messages; DELETE FROM meta;
        CREATE TABLE messages (
          seq INTEGER PRIMARY KEY, id TEXT NOT NULL, project TEXT NOT NULL, time REAL NOT NULL, thread TEXT NOT NULL, session TEXT NOT NULL,
          shared INTEGER NOT NULL, bus INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, question TEXT NOT NULL, body TEXT NOT NULL,
          UNIQUE (project, id)
        );
        CREATE INDEX messages_session ON messages (project, session, seq);
        CREATE INDEX messages_thread ON messages (project, thread, seq);
        CREATE INDEX messages_shared ON messages (project, seq) WHERE shared = 1;
        CREATE INDEX messages_bus ON messages (project, time) WHERE bus = 1;
        CREATE INDEX messages_question ON messages (project, question) WHERE question != '';
        CREATE VIRTUAL TABLE words USING fts5(body, content='messages', content_rowid='seq', tokenize='unicode61 remove_diacritics 2');
        INSERT INTO meta VALUES ('version', '${version}');
        COMMIT;`);
    }
    db.prepare("SELECT rowid FROM words LIMIT 1").get();
    db.prepare("UPDATE meta SET value = MAX(0, value - ?) WHERE key = 'cursor'").run(REINDEX);
    return {
      db,
      cursor: db.prepare("SELECT value FROM meta WHERE key = 'cursor'"),
      advance: db.prepare("INSERT INTO meta VALUES ('cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"),
      insert: db.prepare("INSERT OR IGNORE INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      words: db.prepare("INSERT INTO words (rowid, body) VALUES (?, ?)"),
      asker: db.prepare("SELECT session FROM messages WHERE project = ? AND question = ?"),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function activityRow(event: Json, e: Json): Row | null {
  if (e.type !== "text" && e.type !== "prompt" || e.agent || !e.session) return null;
  const agent = addressOf(e.from, e.session);
  if (e.type === "text") return message({ id: event.id, session: agent, bus: 0, sender: agent, recipient: "operator", body: e.output });
  return e.system === true || !operatorPrompt(e.input, {}) ? null
    : message({ id: event.id, session: agent, bus: 0, sender: "operator", recipient: agent, body: e.input });
}

// The message an event carries, or null for machine traffic: receipts, approvals, system messages, tool rows.
function rowOf(project: string, thread: string, event: Json): Row | null {
  const record = readWireRecord(event.message);
  const e = record && record.v !== 1 ? projectEvent(record) : record;
  if (e?.kind === "activity") return activityRow(event, e);
  if (!e || e.kind === "question") {
    const question = parseQuestionText(e || event.message);
    if (question) return message({ id: event.id, session: sessionOf(question.sender), shared: 1, sender: question.sender, recipient: "all", question: question.id, body: question.body });
  }
  if (e) {
    // A copy of a project mention repeats the project's own post.
    if (e.kind !== "msg" || e.system === true || e.mentionedIn) return null;
    const sender = addressOf(e.from, e.session);
    // A thread post reaches each listener as a copy that names it, so the copy stands in for a post this cache never fetched.
    const post = thread || (e.channel && e.threadId ? e.threadId : "");
    if (post) return message({ id: thread ? event.id : e.channel, thread: post, sender, recipient: "all", body: e.body });
    const recipient = addressOf(e.to, e.toSession);
    return message({ id: event.id, session: sessionOf(sender) || sessionOf(recipient), shared: e.to === "all" ? 1 : 0, sender, recipient, body: e.body });
  }
  const reply = readReply(event);
  if (reply) {
    // Only an answer to a question reads as a message; a reply to an approval is a button press.
    const asker = reply.skipped ? undefined : current().asker.get(project, reply.id)?.session as string | undefined;
    return asker === undefined || reply.skipped ? null : message({ id: event.id, session: asker, shared: 1, sender: "operator", recipient: asker || "all", body: reply.answer });
  }
  return String(event.message).startsWith("{") ? null : message({ id: event.id, shared: 1, sender: "operator", recipient: "all", body: event.message });
}

/** Indexes the next batch of history; false once nothing is left. */
function step(): boolean {
  const { db, cursor, advance } = current();
  const from = Number(cursor.get()?.value ?? 0);
  const events = fromHistory().readEvents.all(from, BATCH) as { seq: number; topic: string; time: number; payload: string }[];
  if (!events.length) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another server on the same state directory may have indexed this batch first.
    if (Number(cursor.get()?.value ?? 0) === from) {
      for (const { seq, topic, time, payload } of events) add(seq, topic, time, payload);
      advance.run(events.at(-1)?.seq ?? from);
    }
    db.exec("COMMIT");
  } catch (error) {
    // SQLite has already rolled back after some errors, a full disk among them.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return events.length === BATCH;
}

function add(seq: number, topic: string, time: number, payload: string): void {
  const [, project, activity, inbox, thread] = TOPIC.exec(topic) || [];
  if (!activity && !inbox && !thread) return;
  let row: Row | null;
  // One malformed event must not stop the index at its place for good.
  try { row = rowOf(project, thread ? "th_" + thread : "", JSON.parse(payload)); } catch { return; }
  const body = typeof row?.body === "string" ? mask(row.body) : "";
  if (!row || !body) return;
  const key = Math.floor(time) * SECOND + seq % SECOND;
  const { insert, words } = current();
  if (insert.run(key, row.id, project, time, row.thread, row.session, row.shared, row.bus, row.sender, row.recipient, row.question, body).changes) words.run(key, body);
}

function search(text: string, projects: string[]): Json {
  const query = ftsQuery(text);
  if (!query) return { hits: [], more: false };
  const rows = current().db.prepare(`SELECT m.id, m.project, m.time, m.thread, m.session, m.sender, snippet(words, 0, char(1), char(2), '…', ${SNIPPET_WORDS}) AS snippet
    FROM words JOIN messages m ON m.seq = words.rowid
    WHERE words MATCH ? AND m.project IN (SELECT value FROM json_each(?)) AND ${NOT_ECHO}
    ORDER BY words.rowid DESC LIMIT ${HITS + 1}`).all(query, JSON.stringify(projects)) as Json[];
  return { hits: rows.slice(0, HITS).map(({ snippet, ...hit }) => ({ ...hit, parts: snippetParts(snippet) })), more: rows.length > HITS };
}

/** The messages on both sides of one, in its thread, session or project chat. */
function around({ project, at, thread, sessions }: Extract<SearchRequest, { type: "around" }>): Json {
  const { db } = current();
  const found = db.prepare("SELECT seq FROM messages WHERE project = ? AND id = ?").get(project, at);
  if (!found) return { messages: [] };
  const scope = thread || sessions.length ? "(m.thread = ? AND m.thread != '' OR m.session IN (SELECT value FROM json_each(?)))"
    : "(m.shared = 1 OR m.thread = ? AND m.session = '' AND ? = '[]')";
  const side = (compare: string, order: string, limit: number) => db.prepare(`SELECT m.seq, m.id, m.time, m.sender, m.recipient, m.body FROM messages m
    WHERE m.project = ? AND ${scope} AND m.seq ${compare} ? AND (m.id = ? OR ${NOT_ECHO}) ORDER BY m.seq ${order} LIMIT ${limit}`)
    .all(project, thread, JSON.stringify(sessions), found.seq as number, at) as Json[];
  const messages = [...side("<=", "DESC", AROUND + 1).reverse(), ...side(">", "ASC", AROUND)];
  return { messages: messages.map(({ seq, sender, recipient, ...item }) => ({ ...item, kind: "Message", sender, from: sender, to: recipient })) };
}

/** One step, unless a failed one is still waiting its turn; true while history is left. A failure keeps what is indexed. */
function catchUp(): boolean {
  if (Date.now() < retryAt) return false;
  try {
    const more = withIndex(step);
    retryMs = IDLE_MS;
    return more;
  } catch (error) {
    retryAt = Date.now() + retryMs;
    retryMs = Math.min(retryMs * 4, RETRY_MAX_MS);
    // A file error's message holds the whole path; the log needs the file's name only.
    const reason = (error as Error).message.replaceAll(dirname(file) + sep, "");
    console.error(maskCredentials(`temmo-ui: search index ${basename(file)}: ${reason}; next try in ${Math.round((retryAt - Date.now()) / 1000)} s`));
    return false;
  }
}

/** Moves the history's write-ahead log into its file. One that a reader held up is tried again at the next tick. */
function checkpoint(): void {
  try {
    reading ??= openSource();
    const last = Number(reading.lastEvent.get()?.seq);
    if (last - checkpointedAt < CHECKPOINT_EVENTS) return;
    const db = new DatabaseSync(source);
    try {
      const { log, checkpointed } = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as { log: number; checkpointed: number };
      if (log === checkpointed) checkpointedAt = last;
    } finally { db.close(); }
  } catch (error) {
    console.error(maskCredentials(`temmo-ui: history checkpoint: ${(error as Error).message.replaceAll(dirname(file) + sep, "")}`));
  }
}

function answer(request: SearchRequest): Json {
  // New messages are few once the index has caught up, so a query sees them without waiting for the next tick.
  catchUp();
  return withIndex(() => {
    const result = request.type === "search" ? search(request.query, request.projects) : around(request);
    return { ...result, pending: Math.max(0, Number(fromHistory().lastEvent.get()?.seq) - Number(current().cursor.get()?.value ?? 0)) };
  });
}

function pump(): void {
  const more = catchUp();
  checkpoint();
  setTimeout(pump, more ? PAUSE_MS : Math.max(IDLE_MS, retryAt - Date.now()));
}

parentPort?.on("message", (request: SearchRequest) => {
  try { parentPort?.postMessage({ result: answer(request) }); }
  catch (error) { parentPort?.postMessage({ error: maskCredentials((error as Error).message) }); }
});
pump();
