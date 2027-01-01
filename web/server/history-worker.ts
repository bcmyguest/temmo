// Reads whole topics of the UI's event history off the server's event loop (history-reader.ts).
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { projectEvent, readWireRecord } from "../../lib/agui.ts";
import { attachmentOf } from "../../lib/attachment-cache.ts";
import type { ReadRequest, StoredRow } from "./history-reader.ts";

// Rows per read: in rollback mode the history's writer waits while a read holds the file, and other requests take turns between reads.
const BATCH = 500;

const db = new DatabaseSync(workerData as string, { readOnly: true, timeout: 5000 });
const forward = db.prepare(`SELECT rowid AS sequence, time, payload FROM events
  WHERE topic = ? AND (time, rowid) > (?, ?) ORDER BY time, rowid LIMIT ${BATCH}`);
// Newest first. A row without the text comes back without its payload, so only candidates are copied and parsed.
const backward = db.prepare(`SELECT rowid AS sequence, time, CASE WHEN instr(payload, ?) THEN payload END AS payload FROM events
  WHERE topic = ? AND (time, rowid) < (?, ?) ORDER BY time DESC, rowid DESC LIMIT ${BATCH}`);
const one = db.prepare("SELECT rowid AS sequence, time, payload FROM events WHERE topic = ? AND id = ?");

async function collect(topic: string, keep: (row: StoredRow) => boolean): Promise<StoredRow[]> {
  const kept: StoredRow[] = [];
  let rows = forward.all(topic, -Infinity, 0) as StoredRow[];
  while (rows.length) {
    for (const row of rows) if (keep(row)) kept.push(row);
    const last = rows.at(-1) as StoredRow;
    await nextTurn();
    rows = forward.all(topic, last.time, last.sequence) as StoredRow[];
  }
  return kept;
}

function promptFilter(session: string): (row: StoredRow) => boolean {
  const named = new Set<string>();
  const label = session.slice(session.indexOf("#") + 1);
  return ({ payload }) => {
    if (!payload.includes(label)) return false;
    const record = readWireRecord(JSON.parse(payload).message);
    const event = record && record.v !== 1 ? projectEvent(record) : record;
    if (event?.kind !== "activity") return false;
    const agent = event.from + "#" + event.session;
    if (session && agent !== session) return false;
    const kind = agent + " " + event.type;
    const first = !named.has(kind);
    named.add(kind);
    return first || event.type === "prompt";
  };
}

async function hasFile(topics: string[], file: string, text: boolean): Promise<boolean> {
  for (const topic of topics) {
    let rows = backward.all(file, topic, Infinity, 0) as StoredRow[];
    while (rows.length) {
      // The name can also stand in a message's text, so the event itself must carry the attachment.
      if (rows.some(({ payload }) => payload && attachmentOf(JSON.parse(payload), { text })?.file === file)) return true;
      const last = rows.at(-1) as StoredRow;
      await nextTurn();
      rows = backward.all(file, topic, last.time, last.sequence) as StoredRow[];
    }
  }
  return false;
}

async function answer(request: ReadRequest): Promise<StoredRow[] | boolean> {
  switch (request.type) {
    case "events": return collect(request.topic, () => true);
    case "prompts": return collect(request.topic, promptFilter(request.session));
    case "ids": return request.ids.flatMap(id => (one.get(request.topic, id) as StoredRow | undefined) ?? []);
    case "file": return hasFile(request.topics, request.file, request.text);
  }
}

parentPort?.on("message", async ({ id, request }: { id: number; request: ReadRequest }) => {
  try { parentPort?.postMessage({ id, result: await answer(request) }); }
  catch (error) { parentPort?.postMessage({ id, error: (error as Error).message }); }
});
