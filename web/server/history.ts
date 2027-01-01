import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LEGACY_TOPIC_PREFIX, TOPIC_PREFIX } from "../../lib/names.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- events are stored and returned as JSON
type Json = any;
/** The UI's local event history and read positions for one bus. */
export type History = {
  add: (topic: string, events: Json[]) => Json[];
  events: (topic: string, limit?: number) => Json[];
  position: (conversation: string, reader: string) => number;
  mark: (conversation: string, reader: string, sequence: number) => void;
  /** When the operator last cleared the conversation's chat (epoch seconds), else 0. */
  cleared: (conversation: string) => number;
  /** Hides what came before `time`; 0 shows the whole chat again. The events stay. */
  clear: (conversation: string, time: number) => void;
  close: () => void;
};

/** The write-ahead log's size at which the server moves it into the file itself. The search worker does that much earlier, off the event loop. */
const WAL_MAX_BYTES = 64 * 1024 * 1024;
const PAGE_BYTES = 4096;
const LOCK_WAIT_MS = 5000;

type StoreConfig = { stateDir: string; url: string; token?: string };

/** The history database of one bus. */
export function historyFile(cfg: StoreConfig): string {
  const key = createHash("sha256").update(JSON.stringify([cfg.url, cfg.token])).digest("hex");
  return join(cfg.stateDir, "ui-history", key + ".sqlite");
}

const modeOf = (db: DatabaseSync) => db.prepare("PRAGMA journal_mode").get()?.journal_mode;

/** Opens the file in write-ahead mode, where storing an event does not wait for the disk. A file another program holds, or a file system that cannot do it, opens in the old mode. */
function openFile(file: string): DatabaseSync {
  const open = () => new DatabaseSync(file, { timeout: LOCK_WAIT_MS });
  const db = open();
  try {
    // SQLite can report the mode as on and then fail every write, so this asks for the write lock too.
    db.exec("PRAGMA journal_mode = WAL; BEGIN IMMEDIATE; COMMIT");
    return db;
  } catch (error) {
    console.error(`temmo-ui: the event history stays in its old mode: ${(error as Error).message}`);
  }
  if (modeOf(db) !== "wal") return db;
  db.close();
  // Only a connection with the file to itself can leave write-ahead mode where the shared memory it needs is missing.
  const alone = open();
  try { alone.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = DELETE"); } catch { /* another program uses the file in this mode, so it works there */ }
  alone.close();
  return open();
}

export function openHistory(cfg: StoreConfig): History {
  const file = historyFile(cfg);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, "a", 0o600));
  const db = openFile(file);
  // Set by close(): every prepared statement below is finalized then, so a read that arrives after it must not run.
  let closed = false;
  db.exec(`
    ${modeOf(db) === "wal" ? `PRAGMA synchronous = NORMAL; PRAGMA wal_autocheckpoint = ${WAL_MAX_BYTES / PAGE_BYTES}; PRAGMA journal_size_limit = ${WAL_MAX_BYTES};` : ""}
    CREATE TABLE IF NOT EXISTS events (
      topic TEXT NOT NULL, id TEXT NOT NULL, time REAL NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (topic, id)
    );
    CREATE INDEX IF NOT EXISTS events_time ON events (topic, time);
    CREATE TABLE IF NOT EXISTS read_positions (
      conversation TEXT NOT NULL, reader TEXT NOT NULL, sequence INTEGER NOT NULL,
      PRIMARY KEY (conversation, reader)
    );
    CREATE TABLE IF NOT EXISTS cleared (conversation TEXT PRIMARY KEY, time REAL NOT NULL);
  `);
  // Rows cached under an ai-collab- topic move to its temmo- name once, keeping their rowid (the read sequence);
  // a row the new name already holds is dropped (docs/rename.md).
  db.exec(`
    UPDATE OR IGNORE events SET topic = '${TOPIC_PREFIX}' || substr(topic, ${LEGACY_TOPIC_PREFIX.length + 1}),
      payload = CASE WHEN json_valid(payload) THEN json_set(payload, '$.topic', '${TOPIC_PREFIX}' || substr(topic, ${LEGACY_TOPIC_PREFIX.length + 1})) ELSE payload END
      WHERE topic GLOB '${LEGACY_TOPIC_PREFIX}*';
    DELETE FROM events WHERE topic GLOB '${LEGACY_TOPIC_PREFIX}*';
  `);
  const insert = db.prepare("INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)");
  const select = db.prepare("SELECT rowid AS sequence, payload FROM events WHERE topic = ? ORDER BY time, rowid");
  const recent = db.prepare("SELECT rowid AS sequence, payload FROM events WHERE topic = ? ORDER BY time DESC, rowid DESC LIMIT ?");
  const position = db.prepare("SELECT sequence FROM read_positions WHERE conversation = ? AND reader = ?");
  const mark = db.prepare(`
    INSERT INTO read_positions VALUES (?, ?, ?)
    ON CONFLICT (conversation, reader) DO UPDATE SET sequence = excluded.sequence
      WHERE excluded.sequence > read_positions.sequence
  `);
  const cleared = db.prepare("SELECT time FROM cleared WHERE conversation = ?");
  const clear = db.prepare("INSERT INTO cleared VALUES (?, ?) ON CONFLICT (conversation) DO UPDATE SET time = excluded.time");
  const unclear = db.prepare("DELETE FROM cleared WHERE conversation = ?");
  return {
    add(topic, events) {
      if (closed || !events.length) return [];
      db.exec("BEGIN");
      try {
        const added = events.filter(event => insert.run(topic, event.id, event.time, JSON.stringify(event)).changes);
        db.exec("COMMIT");
        return added;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    events(topic, limit) {
      if (closed) return [];
      const rows = limit === undefined ? select.all(topic) : recent.all(topic, limit).reverse();
      return rows.map(row => ({ ...JSON.parse(row.payload as string), sequence: row.sequence }));
    },
    position: (conversation, reader) => closed ? 0 : (position.get(conversation, reader)?.sequence as number | undefined) ?? 0,
    mark: (conversation, reader, sequence) => { if (!closed) mark.run(conversation, reader, sequence); },
    // Reads answer empty once the store is closed. A UI snapshot already past the hub's `closed` check still asks
    // during shutdown, and a finalized statement threw out of that read (measured 2026-12-20: "statement has been
    // finalized" 3 s after "Stopping temmo-ui", which surfaced as "events failed (502)").
    cleared: conversation => closed ? 0 : (cleared.get(conversation)?.time as number | undefined) ?? 0,
    clear: (conversation, time) => { if (closed) return; if (time > 0) clear.run(conversation, time); else unclear.run(conversation); },
    close: () => { closed = true; db.close(); },
  };
}
