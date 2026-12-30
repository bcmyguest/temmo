/**
 * `temmo afk`: AFK mode for a project or all of them, and the park loop that waits for Space at a terminal.
 * Moved out of lib/cli.ts so the dispatcher stays small; runCli keeps the one-line dispatch.
 */
import type { ReadStream } from "node:tty";
import { AUTO_SCOPES, DEFAULT_AUTO_SCOPE, MODES, currentRecord, operatorConfigs, projectRecord, publishAfk, publishMode } from "./mode.ts";
import { AWAY_MODES, DEFAULT_AWAY, IDLE_MINUTES, explainMode, isIdleMinutes, type AwayPolicy } from "./mode-record.ts";

type Env = NodeJS.ProcessEnv;
/** An output stream; isTTY is read by afk park. */
type Out = NodeJS.WritableStream & { isTTY?: boolean };
type Streams = { out: Out; err: Out };
export type KeyInput = Pick<ReadStream, "isRaw" | "readableFlowing" | "isTTY" | "on" | "off" | "once" | "pause" | "resume" | "setRawMode">;

async function waitForLocalKey(input: KeyInput): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw;
    const wasFlowing = input.readableFlowing === true;
    const finish = (local: boolean, error?: Error) => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      if (!wasFlowing) input.pause();
      try {
        input.setRawMode(wasRaw);
      } catch (restoreError) {
        reject(error ?? restoreError);
        return;
      }
      if (error) reject(error);
      else resolve(local);
    };
    const onData = (chunk: Buffer | string) => {
      const key = String(chunk);
      if (key === " ") finish(true);
      if (key === "\x03") finish(false);
    };
    const onEnd = () => finish(false);
    const onError = (error: Error) => finish(false, error);

    input.setRawMode(true);
    input.once("end", onEnd);
    input.once("error", onError);
    input.on("data", onData);
    input.resume();
  });
}

const AFK_SETTINGS = ["clear", "away", "idle"];
const AFK_USAGE = `temmo: usage: afk ${MODES.join("|")}|park, or afk auto [${AUTO_SCOPES.join("|")}]; afk clear follows terminal prompts, `
  + `with afk away ${AWAY_MODES.join("|")} [auto scope] and afk idle <${IDLE_MINUTES.join("-")} minutes>\n`;

export async function afk([mode, ...extra]: string[], { env, out, err, now, input }: Streams & { env: Env; now?: () => number; input: KeyInput }): Promise<number> {
  const cfgs = operatorConfigs(env);
  if (!cfgs.length) {
    err.write("temmo: afk: no enabled project in projects.json or the environment\n");
    return 2;
  }
  if (mode === undefined) {
    // A mode this machine has never read is unknown; printing OFF here would claim the operator is at the terminal.
    for (const cfg of cfgs) {
      const record = await currentRecord(cfg);
      const shown = record && explainMode(record);
      const detected = shown && record.prompt && (shown.why === "present" || shown.why === "idle") ? `\tlast terminal prompt ${new Date(record.prompt).toISOString()}` : "";
      out.write(`${cfg.project}\t${shown ? [shown.mode.mode, shown.mode.scope].filter(Boolean).join(" ") : "unknown"}${detected}\n`);
    }
    return 0;
  }
  if (AFK_SETTINGS.includes(mode)) return afkSetting(cfgs, mode, extra, { out, err, now });
  const scope = mode === "auto" ? extra.shift() : undefined;
  if (extra.length || (!MODES.includes(mode) && mode !== "park") || (scope !== undefined && !AUTO_SCOPES.includes(scope))) {
    err.write(AFK_USAGE);
    return 1;
  }
  if (mode === "park") {
    if (!input.isTTY || !out.isTTY) {
      err.write("temmo: afk park requires an interactive terminal\n");
      return 1;
    }
    out.write("Press Space to switch to local control, or Ctrl-C to close.\n");
    if (!await waitForLocalKey(input)) return 130;
    mode = "off";
  }
  const results = await publishMode(cfgs, mode, { ...(now ? { now: now() } : {}), ...(scope ? { scope } : {}) });
  const shown = mode === "auto" ? `auto ${scope ?? DEFAULT_AUTO_SCOPE}` : mode;
  return afkResults(results, shown, { out, err });
}

function afkResults(results: Awaited<ReturnType<typeof publishMode>>, shown: string, { out, err }: Pick<Streams, "out" | "err">): number {
  for (const r of results) out.write(r.ok ? `afk ${shown}: ${r.project}\n` : "");
  for (const r of results) if (!r.ok) err.write(`temmo: afk ${shown}: ${r.project}: ${r.error}\n`);
  return results.every((r) => r.ok) ? 0 : 1;
}

/** `afk clear`, `afk away <mode> [scope]` and `afk idle <minutes>`: what terminal prompts decide once no mode is held by hand. */
async function afkSetting(cfgs: ReturnType<typeof operatorConfigs>, name: string, args: string[], { out, err, now }: Pick<Streams, "out" | "err"> & { now?: () => number }): Promise<number> {
  // A mode set on another machine must be read first, or clearing would publish an older one.
  await Promise.all(cfgs.map((cfg) => currentRecord(cfg)));
  const { ts: _set, ...away } = projectRecord(cfgs).away ?? DEFAULT_AWAY;
  const [value, scope] = args;
  let change: { clear?: boolean; away?: Omit<AwayPolicy, "ts"> } | null = null;
  if (name === "clear" && !args.length) change = { clear: true };
  if (name === "idle" && args.length === 1 && isIdleMinutes(Number(value))) change = { away: { ...away, idle: Number(value) } };
  if (name === "away" && AWAY_MODES.includes(value) && args.length <= (value === "auto" ? 2 : 1) && (scope === undefined || AUTO_SCOPES.includes(scope))) {
    change = { away: { mode: value, idle: away.idle, ...(value === "auto" ? { scope: scope ?? DEFAULT_AUTO_SCOPE } : {}) } };
  }
  if (!change) {
    err.write(AFK_USAGE);
    return 1;
  }
  return afkResults(await publishAfk(cfgs, change, now ? { now: now() } : {}), [name, ...args].join(" "), { out, err });
}