import { stripControl } from "../format.ts";

const REASON_MAX = 200;

/** The reason the runner marked an owned record's harness offline, or "". */
export function downReason(owned: Record<string, unknown> | null | undefined): string {
  const reason = (owned?.down as { reason?: unknown } | undefined)?.reason;
  return typeof reason === "string" ? stripControl(reason).slice(0, REASON_MAX) : "";
}

/** When the runner marked the owned harness down, in epoch ms; 0 when the record holds no positive finite time. */
export function downAt(owned: Record<string, unknown> | null | undefined): number {
  const at = (owned?.down as { at?: unknown } | undefined)?.at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : 0;
}
