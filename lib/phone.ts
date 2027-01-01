/**
 * `temmo phone` (docs/phone-ui.md#tailscale): one command that makes the UI reachable from a phone over Tailscale.
 * Checks tailscale is installed and signed in, asks y/N (--yes skips; no terminal without --yes changes nothing),
 * serves the UI port privately (never funnel) or reuses the entry that already serves it, stores the tailnet
 * origin in defaults.json (never in a unit file) and prints the address. It never restarts a service: it prints
 * the command that does. --status shows the address, the serve state and whether the addresses answer; --off
 * removes only what this command added.
 */
import fs from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";
import { installedServices } from "./names.ts";
import { readJson, withLock } from "./store.ts";
import { replaceKeysUnlocked } from "./concurrency.ts";
import { defaultRun, defaultWhich } from "./setup.ts";
import type { Run, Which } from "./setup-services.ts";
import type { KeyInput } from "./afk-cli.ts";
import { uiOriginSetting } from "./ui-origin.ts";
import {
  planServe, funnelKeys, originFromKey, tsServeArgv, tsServeOffArgv, tailscaleState, tailnetHostOf, serveStatus,
} from "./phone-serve.ts";
import type { ServePlan, TailnetState } from "./phone-serve.ts";

type Env = NodeJS.ProcessEnv;
type Out = NodeJS.WritableStream;

/** The UI's local address: TEMMO_UI_PORT over the 8795 that setup installs (lib/setup.ts UI_PORT). */
function uiTarget(env: Env): string {
  return `http://127.0.0.1:${Number(env.TEMMO_UI_PORT) || 8795}`;
}

/** The UI port the serve entry and the origin belong to; the same reading lib/previews.ts makes. */
function uiPort(env: Env): number {
  return Number(env.TEMMO_UI_PORT) || 8795;
}

/** defaults.json in this env's config dir: where `temmo phone` stores the origin, beside setup's own keys. */
function defaultsFile(env: Env): string {
  return path.join(configDir(env), "defaults.json");
}
/**
 * What temmo phone records beside uiOrigin, so --off removes only what the command added: the origin it stored,
 * and whether a serve entry on 443 is temmo's own addition (a re-run or a reused entry never claims it anew).
 */
export type PhoneRecord = { origin: string; serveAdded: boolean };

/**
 * Store (or, with null, remove) the phone origin and its record in defaults.json, keeping every other key. The
 * write goes through replaceKeysUnlocked, the same rules replaceKey enforces: the caller holds defaults.json's
 * lock (phoneEnable and phoneOff do), a file that is not a JSON object is refused instead of overwritten, the
 * old file is backed up, and the new one lands atomically at mode 0600.
 */
export function setPhoneOrigin(env: Env, origin: string | null, serveAdded = false): void {
  replaceKeysUnlocked(defaultsFile(env), origin === null
    ? { uiOrigin: null, phone: null }
    : { uiOrigin: origin, phone: { origin, serveAdded } });
}

/** The stored phone record, or null when there is none or it is not the shape temmo wrote. */
export function phoneRecord(env: Env): PhoneRecord | null {
  const existing = readJson<Record<string, unknown>>(defaultsFile(env));
  const rec = existing && typeof existing === "object" ? existing.phone : undefined;
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
  const { origin, serveAdded } = rec as Record<string, unknown>;
  return typeof origin === "string" && typeof serveAdded === "boolean" ? { origin, serveAdded } : null;
}

/** Refuse with the plan's blocker lines: temmo never replaces or shares a serve entry that is not its own. */
function refuse(err: Out, blockers: string[]): number {
  err.write(`temmo phone: refusing: ${blockers.join("; ")}\n`
    + "temmo phone only serves its own UI port, privately; free the entry or move the other app, then run temmo phone again\n");
  return 1;
}

/** Ask one y/N question on the terminal; anything but y/yes, and EOF, answer no. */
export function askYesNo(question: string, out: Out, stdin: KeyInput & { readableEnded?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    out.write(`${question} [y/N] `);
    let buffer = "";
    let settled = false;
    const answer = (value: boolean): void => {
      if (settled) return;
      settled = true;
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      // A flowing stdin would keep the process alive and swallow the next answer.
      stdin.pause();
      resolve(value);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += String(chunk);
      const line = buffer.indexOf("\n");
      if (line >= 0) answer(/^y(?:es)?$/i.test(buffer.slice(0, line).trim()));
    };
    const onEnd = (): void => answer(false);
    if (stdin.readableEnded) return onEnd();
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.resume();
  });
}

/** Whether the local UI answers on target: any HTTP response counts; a timeout or refusal does not. */
async function answers(target: string): Promise<boolean> {
  try {
    await fetch(target, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * The check of the stored https address: "answers"; "no-access", this machine cannot look the name up (the
 * fetch failed with ENOTFOUND or EAI_AGAIN — tailscale shows a Service's name only to devices the policy lets
 * reach it, so the hosting machine often cannot); or "no-answer".
 */
type OriginCheck = "answers" | "no-access" | "no-answer";
async function checkOrigin(origin: string, fetchImpl: typeof fetch): Promise<OriginCheck> {
  try {
    await fetchImpl(origin, { signal: AbortSignal.timeout(2000) });
    return "answers";
  } catch (e) {
    const code = (e as { cause?: { code?: unknown } })?.cause?.code;
    return code === "ENOTFOUND" || code === "EAI_AGAIN" ? "no-access" : "no-answer";
  }
}

/**
 * `temmo phone --status`: the stored address, whether serve still carries it, and whether the addresses answer.
 * Exit 0 only when the UI is served and both the local UI and the stored origin answer; a reused address counts
 * as served, and "served: unknown" (no tailscale, unreadable status) is a failure, not a pass. One exception:
 * when the entry in use is a Service whose name this machine cannot look up, the origin is "cannot be checked"
 * and does not fail the exit — the address may still work from the phone.
 */
async function phoneStatus(env: Env, out: Out, err: Out, run: Run, which: Which, fetchImpl: typeof fetch = fetch): Promise<number> {
  const origin = uiOriginSetting(env);
  if (!origin) {
    err.write("temmo phone: no origin stored yet; run: temmo phone\n");
    return 1;
  }
  out.write(`origin: ${origin}\n`);
  let served = false;
  let entryScope: "machine" | "service" | null = null;
  const bin = which("tailscale", env);
  if (!bin) out.write("served: unknown (tailscale is not installed)\n");
  else {
    const status = serveStatus(run, bin);
    if (status.error) out.write(`served: unknown (${status.error})\n`);
    else {
      const plan = planServe(status.document, uiPort(env), tailnetHostOf(run, bin));
      const funnel = funnelKeys(status.document);
      // --status names the funnel state whether or not the entry is temmo's, and never calls a funnel entry private.
      const state = plan.entry && funnel.includes(plan.entry.hostPort) ? "public (funnel)" : "private, tailnet only";
      served = plan.entry !== null;
      entryScope = plan.entry?.scope ?? null;
      out.write(plan.entry
        ? `served: yes (${state}, ${plan.entry.hostPort} -> ${plan.entry.proxy})\n`
        : "served: no; run: temmo phone\n");
      out.write(funnel.length ? `funnel: on — ${funnel.join(", ")} is public\n` : "funnel: off (nothing is public)\n");
    }
  }
  const target = uiTarget(env);
  const localOk = await answers(target);
  out.write(`local UI ${target}: ${localOk ? "answers" : "does not answer"}\n`);
  // The stored https address is checked beside the local one, but only when something serves it.
  let originOk = false;
  if (!served) out.write(`stored origin ${origin}: not served\n`);
  else {
    const check = await checkOrigin(origin, fetchImpl);
    if (check === "answers") {
      originOk = true;
      out.write(`stored origin ${origin}: answers\n`);
    } else if (check === "no-access" && entryScope === "service") {
      // The lookup failed because this machine has no access to the Service; the address may work from the phone.
      originOk = true;
      out.write(`stored origin ${origin}: cannot be checked from this machine, which has no access to that Service; open it on the phone\n`);
    } else out.write(`stored origin ${origin}: does not answer\n`);
  }
  return served && localOk && originOk ? 0 : 1;
}

/** The line a held lock prints: this command never waits for it, it says so and exits. */
function busy(err: Out): number {
  err.write("temmo phone: defaults.json is busy; another temmo process holds its lock, nothing was changed\n");
  return 1;
}

/**
 * `temmo phone --off`: remove the serve entry and the stored origin, but only what this command added. A reused
 * address, or other apps' Services beside it, leaves every serve entry alone. The stored origin goes only when
 * the phone record exists; a TEMMO_UI_ORIGIN in the env still applies afterwards. Under defaults.json's lock,
 * without waiting: a held lock ends the command at once.
 */
async function phoneOff(env: Env, out: Out, err: Out, run: Run, which: Which): Promise<number> {
  const held = await withLock(defaultsFile(env), () => phoneOffHeld(env, out, err, run, which), { waitMs: 0 });
  return held.locked ? held.value : busy(err);
}

async function phoneOffHeld(env: Env, out: Out, err: Out, run: Run, which: Which): Promise<number> {
  const record = phoneRecord(env);
  const bin = which("tailscale", env);
  if (bin) {
    const host = tailnetHostOf(run, bin);
    const status = serveStatus(run, bin);
    if (status.error) {
      err.write(`temmo phone: cannot read serve status: ${status.error}\n`);
      return 1;
    }
    const plan = planServe(status.document, uiPort(env), host);
    if (plan.blockers.length) return refuse(err, plan.blockers);
    // The serve entry goes only when the record says temmo phone added it and this machine's own 443 still holds
    // exactly that entry. A reused address, another app's entry, or a Service is left alone.
    if (plan.ours && record?.serveAdded === true) {
      const off = run(bin, tsServeOffArgv());
      if (off.code !== 0) {
        err.write(`temmo phone: tailscale serve off failed: ${off.stderr.trim() || off.stdout.trim() || `exited ${off.code}`}\n`);
        return 1;
      }
    } else if (plan.ours) {
      out.write("the serve entry on 443 is not one temmo phone added; left in place\n");
    } else if (plan.entry) {
      out.write(`the UI is served at ${plan.entry.hostPort}, an entry temmo phone did not add; left in place\n`);
    }
  }
  // The stored origin goes only when the phone record exists — the command only removes what it stored. A
  // hand-written uiOrigin is left alone, and a TEMMO_UI_ORIGIN in the env keeps applying after the restart.
  if (record) {
    try {
      setPhoneOrigin(env, null);
    } catch (writeErr) {
      err.write(`temmo phone: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}\n`);
      return 1;
    }
    out.write("removed the stored origin\n");
  } else out.write("no origin was stored\n");
  if (env.TEMMO_UI_ORIGIN) out.write(`TEMMO_UI_ORIGIN is set (${env.TEMMO_UI_ORIGIN}) and still applies; unset it to fall back to the stored origin\n`);
  out.write(`restart the UI to drop it: systemctl --user restart ${installedServices(env, ["ui"])[0]}\n`);
  return 0;
}

/**
 * The enable flow: check, plan, ask, then lock only to write. The y/N question can take as long as the operator
 * likes, so the lock is not held while asking; under the lock the serve status is read again and the command
 * stops when the plan changed since the question was asked.
 */
async function phoneEnable({ env, out, err, stdin, run, which, yes, callerRestarts }: {
  env: Env; out: Out; err: Out; stdin?: KeyInput; run: Run; which: Which; yes: boolean; callerRestarts?: boolean;
}): Promise<number> {
  const bin = which("tailscale", env);
  if (!bin) {
    err.write("temmo phone: tailscale is not installed.\n"
      + "Install it from https://tailscale.com/download, sign in to one tailnet as this machine and your phone, then run: temmo phone\n");
    return 1;
  }
  const state = tailscaleState(run, bin);
  if (!state.ready) {
    err.write(`temmo phone: ${state.detail}.\nSign in with: tailscale up\nThen run: temmo phone\n`);
    return 1;
  }
  if (!state.origin) {
    err.write("temmo phone: this machine has no MagicDNS name.\n"
      + "Enable MagicDNS in the Tailscale admin console, then run: temmo phone\n");
    return 1;
  }
  const status = serveStatus(run, bin);
  if (status.error) {
    err.write(`temmo phone: cannot read serve status: ${status.error}\n`);
    return 1;
  }
  const plan = planServe(status.document, uiPort(env), state.host);
  if (plan.blockers.length) return refuse(err, plan.blockers);
  // An entry already serving the UI port — on 443, on another port, or in a Service — is kept: no second entry
  // is added, and its address becomes the stored origin. This holds even when the machine's own 443 belongs to
  // another app: a Service has its own host name, so its address is a different one.
  const origin = plan.entry ? originFromKey(plan.entry.hostPort) : state.origin;
  const file = defaultsFile(env);
  const unit = installedServices(env, ["ui"])[0];
  const target = uiTarget(env);
  out.write("temmo phone will:\n");
  out.write(plan.ours
    ? `  Already serving ${origin}; the serve entry for ${target} is temmo's, so no duplicate is added\n`
    : plan.entry
      ? `  Already serving ${origin}; the UI port is served at ${plan.entry.hostPort}, so no second entry is added\n`
      : `  serve ${target} to the tailnet: tailscale serve --bg --https=443 ${target}\n`);
  out.write(`  store the origin ${origin} in ${file}\n`);
  out.write(callerRestarts
    ? `  restart ${unit}, which reads the origin at start\n`
    : `  leave the service files alone; the UI reads the origin at start, so restart it with: systemctl --user restart ${unit}\n`);
  if (!yes) {
    const input = stdin || process.stdin;
    if (!input.isTTY) {
      err.write("temmo phone: no terminal to ask on and no --yes; nothing was changed\n");
      return 1;
    }
    if (!await askYesNo("Serve the UI to your tailnet?", out, input)) {
      out.write("cancelled; nothing was changed\n");
      return 1;
    }
  }
  const held = await withLock(file, () => phoneEnableHeld({ env, out, err, run, bin, state, plan, origin, unit, file, callerRestarts }), { waitMs: 0 });
  return held.locked ? held.value : busy(err);
}

/** The part of a plan that must not change between the question and the write: what is served, and why not. */
function planSignature(plan: ServePlan): string {
  return JSON.stringify({ ours: plan.ours, entry: plan.entry, reused: plan.reused, blockers: plan.blockers });
}

async function phoneEnableHeld({ env, out, err, run, bin, state, plan, origin, unit, file, callerRestarts }: {
  env: Env; out: Out; err: Out; run: Run; bin: string; state: TailnetState; plan: ServePlan;
  origin: string; unit: string; file: string; callerRestarts?: boolean;
}): Promise<number> {
  const target = uiTarget(env);
  // Before tailscale gets called: when defaults.json is not a JSON object the write below refuses — but only
  // after the serve entry is already added, leaving an orphaned entry --off never removes. Refuse first, with
  // nothing changed. A missing file is fine; setPhoneOrigin creates it.
  if (fs.existsSync(file)) {
    const doc = readJson(file);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      err.write(`temmo phone: ${file} is not a JSON object; fix it by hand first, then run temmo phone again; nothing was changed\n`);
      return 1;
    }
  }
  // Under the lock, read the serve status again: if the plan changed while the operator decided, stop.
  const again = serveStatus(run, bin);
  if (again.error) {
    err.write(`temmo phone: cannot read serve status: ${again.error}\n`);
    return 1;
  }
  const recheck = planServe(again.document, uiPort(env), state.host);
  if (planSignature(recheck) !== planSignature(plan)) {
    err.write("temmo phone: the serve plan changed while you decided; nothing was changed, run temmo phone again\n");
    return 1;
  }
  const served = plan.entry !== null;
  if (!served) {
    // Attached: on a tailnet without HTTPS, tailscale prints the link that turns it on and waits for it.
    const result = run(bin, tsServeArgv(target), { stdio: "inherit" });
    if (result.code !== 0) {
      err.write(`temmo phone: tailscale serve failed: ${result.stderr.trim() || result.stdout.trim() || `exited ${result.code}`}\n`);
      return 1;
    }
  }
  // The record claims the 443 entry only when this run added it, or an earlier temmo phone run already did and
  // the entry in use is still this machine's own 443 with the same origin. A reused address is never claimed.
  const prev = phoneRecord(env);
  try {
    setPhoneOrigin(env, origin, !served || (plan.ours && prev?.serveAdded === true && prev?.origin === origin));
  } catch (writeErr) {
    // The write can still fail after the pre-check — the file changed underneath, or the disk says no. When this
    // run added the serve entry, take it down again so no orphan is left, and say what happened.
    let cleanup = "";
    if (!served) {
      const off = run(bin, tsServeOffArgv());
      cleanup = off.code === 0
        ? "Removed the serve entry this run added; "
        : `Could not remove the serve entry this run added (${off.stderr.trim() || off.stdout.trim() || `exited ${off.code}`}); remove it by hand with: tailscale serve --https=443 off; `;
    }
    err.write(`temmo phone: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}\n`
      + `${cleanup}defaults.json was not changed; fix it and run temmo phone again\n`);
    return 1;
  }
  out.write(served ? `Already serving ${origin}\n` : `Served: ${origin}\n`);
  if (!callerRestarts) out.write(`Stored in ${file}. Restart the UI to read it: systemctl --user restart ${unit}\n`);
  return 0;
}

export type PhoneOptions = {
  env?: Env; out?: Out; err?: Out; stdin?: KeyInput; run?: Run; which?: Which; fetchImpl?: typeof fetch;
  /** Set by setup, which restarts the UI itself after a success. */
  callerRestarts?: boolean;
};
const PHONE_FLAGS = ["--yes", "--status", "--off"];

/**
 * `temmo phone [--yes | --status | --off]`: one command from loopback UI to a phone on the tailnet. Returns the
 * exit code; run and which are injectable the way setup takes them, so tests drive it without a real tailscale.
 */
export async function phone(words: string[], options: PhoneOptions = {}): Promise<number> {
  const env = options.env || process.env;
  const out = options.out || process.stdout;
  const err = options.err || process.stderr;
  const run = options.run || defaultRun;
  const which = options.which || defaultWhich;
  const extra = words.filter((word) => !PHONE_FLAGS.includes(word));
  if (extra.length) {
    err.write(`temmo phone: unknown option ${extra[0]}\nusage: temmo phone [--yes | --status | --off]\n`);
    return 2;
  }
  if (words.includes("--status") && words.includes("--off")) {
    err.write("temmo phone: choose one of --status or --off\n");
    return 2;
  }
  if (words.includes("--status")) return phoneStatus(env, out, err, run, which, options.fetchImpl);
  if (words.includes("--off")) return phoneOff(env, out, err, run, which);
  return phoneEnable({ env, out, err, stdin: options.stdin, run, which, yes: words.includes("--yes"), callerRestarts: options.callerRestarts });
}
