/** Records and shares the time of a prompt typed at a terminal, which marks the operator present in every project. */
import path from "node:path";
import { operatorConfigs, projectRecord, saveProjectMode, sendRecord } from "./mode.ts";
import type { publish } from "./messaging.ts";
import { readJson, writeJson } from "./store.ts";

const SEND_EVERY_MS = 60_000;
const SEND_TIMEOUT_MS = 1500;
// Listed by the phone app without sound: a prompt is no news to the operator who typed it.
const PRESENCE_PRIORITY = 1;

/** Keeps the prompt's time on this machine first, so this session's own mode is right even with the bus down; the send is returned unawaited in `sent`. */
export async function noteTerminalPrompt(env: NodeJS.ProcessEnv, { now = Date.now(), send }: { now?: number; send?: typeof publish } = {}): Promise<{ sent: Promise<unknown> }> {
  const cfgs = operatorConfigs(env);
  if (!cfgs.length) return { sent: Promise.resolve() };
  const known = projectRecord(cfgs);
  const record = { ...known, prompt: Math.max(known.prompt ?? 0, now) };
  await Promise.all(cfgs.map((cfg) => saveProjectMode(cfg, record)));
  const file = path.join(cfgs[0].stateDir, "terminal-prompt.json");
  const last = readJson<{ sentAt?: number }>(file)?.sentAt ?? 0;
  if (now - last < SEND_EVERY_MS) return { sent: Promise.resolve() };
  const sent = sendRecord(cfgs, record, "temmo: operator at a terminal", { priority: PRESENCE_PRIORITY, signal: AbortSignal.timeout(SEND_TIMEOUT_MS), ...(send ? { send } : {}) })
    .then((results) => { if (results.some((r) => r.ok)) writeJson(file, { sentAt: now }); });
  return { sent };
}
