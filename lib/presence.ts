/** Records and shares the time of a prompt typed at a terminal, which marks the operator present in every project. */
import path from "node:path";
import { DEFAULT_AWAY, mergeRecords } from "./mode-record.ts";
import { currentRecord, operatorConfigs, projectRecord, saveProjectMode, sendRecord } from "./mode.ts";
import type { Cfg, publish } from "./messaging.ts";
import { readJson, writeJson } from "./store.ts";

const SEND_TIMEOUT_MS = 1500;
// Silent and untitled: a prompt is no news to the operator who typed it.
const PRESENCE_PRIORITY = 1;

/**
 * Keeps the prompt's time on this machine first, so this session's own mode is right even with the bus down; the send is
 * returned unawaited in `sent`. Other machines hear of a prompt once per half idle period, so they may read away that
 * much early and never late.
 */
export async function noteTerminalPrompt(env: NodeJS.ProcessEnv, { now = Date.now(), send, cfg }: { now?: number; send?: typeof publish; cfg?: Cfg } = {}): Promise<{ sent: Promise<unknown> }> {
  const cfgs = operatorConfigs(env);
  if (!cfgs.length) return { sent: Promise.resolve() };
  const known = projectRecord(cfgs);
  const record = { ...known, prompt: Math.max(known.prompt ?? 0, now) };
  await Promise.all(cfgs.map((cfg) => saveProjectMode(cfg, record)));
  const file = path.join(cfgs[0].stateDir, "terminal-prompt.json");
  const last = readJson<{ sentAt?: number }>(file)?.sentAt ?? 0;
  if (now - last < (record.away ?? DEFAULT_AWAY).idle * 30_000) return { sent: Promise.resolve() };
  const share = async () => {
    // A mode set by hand on another machine must travel along, or this record would read as no hold.
    const held = await currentRecord(cfg ?? cfgs[0]).catch(() => null);
    const results = await sendRecord(cfgs, mergeRecords(held, record) ?? record, "", { priority: PRESENCE_PRIORITY, signal: AbortSignal.timeout(SEND_TIMEOUT_MS), ...(send ? { send } : {}) });
    if (results.some((r) => r.ok)) writeJson(file, { sentAt: now });
  };
  return { sent: share() };
}
