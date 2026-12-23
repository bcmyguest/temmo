// What the Diff tab reads about a session's turns; types alone, so the browser takes nothing from the server.

/** One row of the turn picker: open is the newest turn with no recorded end, unrecorded one whose diff is unknown. */
export type TurnRow = { id: string; at: number; endAt?: number; prompt: string; state: "ended" | "open" | "unrecorded"; reason?: string };
/** Why a turn's diff may hold more, or less, than the agent's own edits; the Diff tab words each one. */
export type TurnCaveat = "moved" | "shared" | "skipped" | "elsewhere" | "submodules";
