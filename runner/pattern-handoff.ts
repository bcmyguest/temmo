// oxlint-disable-next-line typescript/no-explicit-any -- a harness reply is untyped
type Json = any;

/** The event and note a pattern role's reply hands off with on its last line; undefined without a valid one. */
export function patternHandoff(reply: Json) {
  const line = reply?.trimEnd().split("\n").at(-1);
  const prefix = "PATTERN_ADVANCE ";
  if (!line?.startsWith(prefix)) return undefined;
  try {
    const { event, note } = JSON.parse(line.slice(prefix.length));
    if (typeof event === "string" && (note === undefined || typeof note === "string")) return { event, note };
  } catch { /* No valid handoff in this reply. */ }
  return undefined;
}
