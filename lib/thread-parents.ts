/** The thread of a session's parent in another project (docs/threads.md "Helpers"). */

interface Queryable {
  // oxlint-disable-next-line typescript/no-explicit-any -- database rows are untyped JSON
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** Each parent session's newest thread outside `project`, as session address to thread id; `schema` is already validated. */
export async function parentsElsewhere(db: Queryable, schema: string, project: string, parents: unknown[]): Promise<Map<string, string>> {
  const sessions = [...new Set(parents.filter((parent): parent is string => typeof parent === "string" && parent !== ""))];
  if (!sessions.length) return new Map();
  const { rows } = await db.query(
    `SELECT DISTINCT ON (session) session, thread_id FROM ${schema}.thread_sessions
     WHERE session = ANY($1) AND project <> $2 ORDER BY session, joined_at DESC, thread_id`,
    [sessions, project],
  );
  return new Map(rows.map((row) => [row.session, row.thread_id]));
}
