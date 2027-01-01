// What a close leaves behind: the work that stayed in the sandbox, and the close of a session the runner never recovered.
import { basename } from "node:path";
import { sessionSandbox } from "../lib/session-box.ts";
import { listOwned, recordSession, writeOwned } from "../lib/sessions/registry.ts";
import type { CloseOptions } from "./types.d.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- an owned record's adapter fields are untyped
type Json = any;
type Cfg = Parameters<typeof listOwned>[0];
type Boxed = { place: string; harness: string; project: string; patternRun?: string; cwd: string };

/** Where the sandbox keeps the session's folder. */
export const leftIn = (record: Boxed): string => `It is in sandbox ${sessionSandbox(record)}, folder /sandbox/work/${basename(record.cwd)}.`;

/** Passes a close's messages on, and remembers whether work stayed behind. */
export function keptWork(record: Boxed, send: (text: string) => Promise<void>) {
  let held = "";
  return {
    tell: (async (text, work) => { if (work) held = text; await send(text); }) as NonNullable<CloseOptions["tell"]>,
    /** The kept work for a close that answered `landed`; "" when all of it reached the host. */
    left: (landed: unknown): string => held || (landed === false && record.place === "openshell" ? leftIn(record) : ""),
  };
}

/**
 * Ends a session the runner has on record but never recovered, so no workflow can end it; null when no project records it.
 * Nothing lands here: the sandbox stays until the sweep finds its work on the host.
 */
export async function closeStored(address: string, { cfgs, sessionCfg, cancel, log }: {
  cfgs: Iterable<Cfg>; sessionCfg: (project: string, harness: string, label: string) => Cfg; cancel: (workflowId: string) => Promise<void>; log: (line: string) => void;
}): Promise<{ status: "ended"; kept?: string } | null> {
  let record: Json = null;
  for (const cfg of cfgs) record ??= listOwned(cfg).find((item) => item.address === address) ?? null;
  if (!record) return null;
  if (record.status !== "ended") {
    await cancel(record.workflowId);
    const cfg = sessionCfg(record.project, record.harness, record.label);
    const { down: _down, closing: _closing, ...rest } = record;
    record = { ...rest, status: "ended", run: null, approvals: [], ...(record.place === "openshell" ? { kept: leftIn(record) } : {}) };
    writeOwned(cfg, record);
    await recordSession(cfg, { id: record.nativeId, cwd: record.cwd, harness: record.harness, event: "ended" })
      .catch((error: Error) => log(`could not record ${address} ended: ${error.message}`));
  }
  return { status: "ended", ...(record.kept ? { kept: record.kept } : {}) };
}
