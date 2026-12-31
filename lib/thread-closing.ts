/**
 * How a finished thread leaves the active list and comes back (docs/threads.md "Closing"): why it closed, the reopening on
 * new activity, and the pull requests recorded on it. A close is the archived status with a reason; the operator's own
 * archive has none and stays archived.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- database rows and request fields are untyped JSON
type Json = any;

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Json[] }>;
}
type Closable = { status?: string; closedReason?: string | null };
type SessionEvent = { id?: unknown; event?: unknown; seenAt?: unknown };

/** Why a thread closed by itself. */
export const CLOSE_REASONS = ["merged", "quiet"];
// reopened: it closed by itself and came back, so the same merge does not close it again.
const STORED_REASONS = [...CLOSE_REASONS, "reopened"];
// Records written without anybody working: an end, a runner restart, a harness reminder.
const PASSIVE_EVENTS = new Set(["ended", "SessionEnd", "owned", "Notification"]);

/** Adds the reason column inside the caller's open migration transaction; an older server never reads it. */
export async function migrateClosing(client: Queryable, schema: string): Promise<void> {
  const reasons = STORED_REASONS.map((reason) => `'${reason}'`).join(",");
  await client.query(`ALTER TABLE ${schema}.threads ADD COLUMN IF NOT EXISTS closed_reason TEXT CHECK (closed_reason IN (${reasons}))`);
}

/** True for a thread that closed by itself, which new activity brings back. */
export const closedByItself = (thread: Closable): boolean => thread.status === "archived" && CLOSE_REASONS.includes(thread.closedReason || "");

/** The reason a status change stores; undefined leaves the stored one. */
export function reasonAfter(thread: Closable, status: string, reason: unknown): string | null | undefined {
  if (status === "archived") return typeof reason === "string" && CLOSE_REASONS.includes(reason) ? reason : null;
  return closedByItself(thread) ? "reopened" : undefined;
}

/** The thread new work in the same place joins: an open one, else the newest that closed by itself. */
export function threadToJoin<T extends Closable>(threads: Iterable<T>, match: (thread: T) => boolean): T | undefined {
  const found = [...threads].filter(match);
  return found.find((thread) => thread.status !== "archived") || found.findLast(closedByItself);
}

/** Brings back a thread that closed by itself, and the closed threads it helps; any other thread stays as it is. */
export async function reopenClosed(db: Queryable, schema: string, id: string, at: number): Promise<void> {
  await db.query(
    `WITH RECURSIVE up(id, parent) AS (
       SELECT id, parent_thread_id FROM ${schema}.threads WHERE id = $1
       UNION SELECT t.id, t.parent_thread_id FROM ${schema}.threads t JOIN up ON t.id = up.parent
     )
     UPDATE ${schema}.threads SET status = 'active', closed_reason = 'reopened', updated_at = GREATEST(updated_at, $2)
     WHERE id IN (SELECT id FROM up) AND status = 'archived' AND closed_reason = ANY($3)`,
    [id, at, CLOSE_REASONS],
  );
}

/** Records a pull request found by its branch or number: one row per number, and no change to the thread's order. */
export async function recordPr(db: Queryable, schema: string, id: string, pr: { number: number; url: string | null; head: string; base: string; state: string }, at: number): Promise<void> {
  await db.query(`SELECT id FROM ${schema}.threads WHERE id = $1 FOR UPDATE`, [id]);
  const values = [id, pr.number, pr.url, pr.head, pr.base, pr.state, at];
  const known = await db.query(
    `UPDATE ${schema}.thread_prs SET url = COALESCE($3, url), head = $4, base = $5, state = $6, updated_at = $7 WHERE thread_id = $1 AND number = $2 RETURNING id`,
    values,
  );
  if (known.rows.length) return;
  await db.query(
    `INSERT INTO ${schema}.thread_prs (thread_id, position, number, url, head, base, state, created_at, updated_at)
     SELECT $1, COALESCE(MAX(position) + 1, 0), $2, $3, $4, $5, $6, $7, $7 FROM ${schema}.thread_prs WHERE thread_id = $1`,
    values,
  );
  // New work has its own merge, which may close the thread again.
  await db.query(`UPDATE ${schema}.threads SET closed_reason = NULL WHERE id = $1 AND closed_reason = 'reopened'`, [id]);
}

/** The threads that closed by themselves and hold a session that worked since. */
export function cameBack<T extends Closable & { sessions?: string[]; updatedAt?: number }>(threads: T[], sessions: SessionEvent[]): T[] {
  const worked = new Map(sessions.map((session) => [session.id, PASSIVE_EVENTS.has(String(session.event)) ? 0 : Number(session.seenAt) || 0]));
  return threads.filter((thread) => closedByItself(thread) && thread.sessions?.some((id) => (worked.get(id) || 0) > (thread.updatedAt || 0)));
}
