// Moves a solo thread to another harness or model: the old session stops, a new one opens in the same folder with the
// brief, the pad and a transcript digest, and takes over the old one's address and queued input.
//
// One writer at a time: the old handle closes before the new session opens, and `s.handoff` keeps the old workflow from
// starting a turn until the move settles. The move commits when the new session's claim step sets `replacedBy` on the old
// record; before that a failure or a runner restart leaves the old session usable, after it the old session only closes.
import { randomUUID } from "node:crypto";
import { validateMember } from "../lib/catalog/teams.ts";
import { parseHarnessModel } from "../lib/harness.ts";
import { canMove, handoffDigestStyle, handoffNote } from "../lib/handoff.ts";
import { saferMode } from "../lib/permission-default.ts";
import { maskSecrets } from "../lib/redact.ts";
import { activityDigest, digestTranscript } from "../lib/reflect.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { isProjectPaused, PROJECT_PAUSED } from "../lib/project-pause.ts";
import { openTasks } from "../lib/tasks.ts";
import { permissionSettings } from "./contract.ts";
import { cutResend } from "./move-resend.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records, handles and runner requests are JSON
type Json = any;

/** The runner's effects a handoff needs. */
export type HandoffSeams = {
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  durable: Json;
  sessions: Map<string, Json>;
  configs: Map<string, Json>;
  adapterOf: (harness: string) => Json;
  openshellStarts: (harness: string) => boolean;
  find: (address: string) => Json;
  save: (s: Json) => void;
  start: (request: Json, patternRun: undefined, continuation: Json) => Promise<Json>;
  close: (address: string) => Promise<Json>;
  liveHandle: (s: Json) => Promise<Json>;
  /** Interrupts the running turn; false when its end was not confirmed. */
  stopTurn: (s: Json) => Promise<boolean>;
  cutRun: (s: Json, runId: string | null, reason: string) => Promise<Json>;
  sessionPad: (s: Json) => Promise<string>;
  /** The prompt the thread started with, or "". */
  brief: (s: Json) => Promise<string>;
  notice: (s: Json, text: string) => Promise<void>;
  /** Sends the operator what a close left in the sandbox. */
  tellKept: (s: Json) => (text: string) => Promise<void>;
  startWake: (project: string, address: string, messages: Json[]) => Promise<string | null>;
  /** Queues one direct message on a live session. */
  deliver: (s: Json, message: Json) => Promise<void>;
  /** The secret values this host knows, masked in what the new session reads. */
  seeds: () => string[];
  /** Gives back the start-gap reservation a failed move took, keyed by its move id. */
  releaseStart?: (moveId: string) => void;
};

export const HANDOFF_CUT = "moved to another model by the operator";
const DIGEST_MAX = 10_000;
const MAX_HOPS = 20;

const fail: (status: number, message: string) => never = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createHandoff({ env, log, durable, sessions, configs, adapterOf, openshellStarts, find, save, start, close, liveHandle, stopTurn, cutRun, sessionPad, brief, notice, tellKept, startWake, deliver, seeds, releaseStart }: HandoffSeams) {
  // Why this session cannot move now, or "".
  function refusal(s: Json): string {
    const r = s.record;
    if (r.status === "ended" || s.closing || r.closing) return `${r.address} has ended`;
    if (r.patternRun) return `${r.address} is a team role; switch its model on the run`;
    if (!canMove(r)) return `${r.address} works for another agent; only a thread you started can move`;
    if (isProjectPaused(configs.get(r.project))) return PROJECT_PAUSED;
    if (s.woken) return `${r.address} is answering a message and closes after it`;
    if (s.handoff) return `${r.address} is already moving to another model`;
    if (s.restarting || s.switchingModel || s.compacting || s.openingPr) return `${r.address} is busy with another action; try again when it ends`;
    if (s.unstopped) return `the turn before the last restart of ${r.address} may still write to the folder; move it after its next turn ends`;
    // A stalled turn is offline with its run open: the move cuts it, as a restart does.
    if (r.down && r.run) return "";
    if (r.status === "running" && !s.landing) return `${r.address} is in a turn; stop it or wait for it to end`;
    return s.turning ? `${r.address} is finishing its turn; try again in a moment` : "";
  }

  const mask = (text: string) => maskSecrets(text, seeds());

  async function transcript(s: Json): Promise<string> {
    const { harness, nativeId, cwd, address } = s.record;
    const style = handoffDigestStyle(mask);
    try {
      const { digest } = digestTranscript(harness, { nativeId, cwd, env, maxChars: DIGEST_MAX, style });
      if (digest) return digest;
    } catch (error: Json) { log(`${address}: transcript unreadable: ${error.message}`); }
    // A sandboxed session's transcript stays in its sandbox; its published activity is on the bus.
    await s.publishing;
    return activityDigest(s.cfg, address, { maxChars: DIGEST_MAX, style }).catch(() => "");
  }

  // Stops the old session's turn, then its process, with its work on the host worktree. A turn whose end the harness does
  // not confirm, or a sandbox that cannot land, refuses the move with the session as it was.
  async function stopOld(s: Json) {
    const r = s.record;
    while (s.resuming) await s.resuming.catch(() => {});
    const stalled = r.down && r.run?.id;
    // An exited harness has no turn left to stop, only a record of one.
    const exited = !s.live;
    if (r.place === "openshell") {
      const handle = await liveHandle(s).catch((error: Json) => fail(409, `could not reach the sandbox: ${error.message}`));
      if (stalled && !exited) await stop(s);
      await handle.syncBack?.({ commitsOnly: true }).catch((error: Json) => fail(409, `the sandbox work did not reach the worktree: ${error.message}`));
    } else if (stalled && !exited) await stop(s);
    s.sealed = true;
    while (s.resuming) await s.resuming.catch(() => {});
    const live = s.live;
    s.live = null;
    delete r.down;
    save(s);
    const landed = await live?.close({ tell: tellKept(s) });
    if (stalled && !exited) {
      r.cut = { runId: stalled, at: Date.now(), reason: HANDOFF_CUT };
      save(s);
    } else if (stalled) {
      await cutRun(s, stalled, HANDOFF_CUT);
      s.finished.set(stalled, { outcome: "cancelled", cut: true });
      s.wake();
    }
    if (landed === false) fail(409, "the sandbox did not hand its work to the worktree; the runner log says why");
    return Boolean(stalled);
  }

  async function stop(s: Json) {
    if (await stopTurn(s)) return;
    fail(409, "the stalled turn could not be stopped and may still write to the folder, so the thread did not move; restart the session and move it after its next turn ends");
  }

  async function move(s: Json, target: Json, permissionMode: string, moveId: string) {
    const r = s.record;
    const request = {
      project: r.project, harness: target.harness, ...(target.model ? { model: target.model } : {}), place: r.place, permissionMode,
      prompt: await brief(s) || "Continue this thread.", ...(typeof r.codeMode === "boolean" ? { codeMode: r.codeMode ? "on" : "off" } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.padOff ? { pad: false } : {}),
    };
    // Everything start() would refuse is refused while the old turn still runs. The probe reserves the start gap under
    // this move's id; a failed move releases it again.
    await start(request, undefined, { from: r.address, probe: true, moveId });
    const cut = await stopOld(s);
    const context = handoffNote({ from: r.address, model: r.model, cut, pad: mask(await sessionPad(s)), digest: await transcript(s) });
    return start(request, undefined, { worktree: r.cwd, from: r.address, moveId, context });
  }

  /** Moves the thread at address to `to` (harness:model, or a harness for its default model); resolves {status, session, from}. */
  async function handoff(address: string, to: unknown) {
    const s = find(address);
    const r = s.record;
    const early = refusal(s);
    if (early) fail(409, early);
    const cfg = configs.get(r.project);
    if (typeof to !== "string" || !to.trim() || to.length > 200) fail(400, "Name the model as harness:model");
    const member = await validateMember(to.trim(), cfg, env).catch((error: Json) => fail(400, error.message));
    const target = parseHarnessModel(member) ?? fail(400, "Name the model as harness:model");
    if (target.harness === r.harness && (target.model ?? "") === (r.model ?? "")) fail(409, `${address} already runs on ${member}`);
    const { capabilities } = adapterOf(target.harness);
    if (!(capabilities.places ?? ["folder", "worktree"]).includes(r.place) || (r.place === "openshell" && !openshellStarts(target.harness))) fail(409, `${target.harness} cannot run in ${r.place}`);
    const allowed = capabilities.permissionModes.filter((m: string) => !permissionSettings(target.harness, m, r.place, env).error);
    const mode = saferMode(r.permissionMode, allowed) ?? fail(409, `${target.harness} has no permission mode at or below ${r.permissionMode}`);
    // Checked again with nothing awaited before s.handoff is set, so no turn starts between the two.
    const late = refusal(s);
    if (late) fail(409, late);
    let settle = () => {};
    s.handoff = new Promise<void>((resolve) => { settle = resolve; });
    s.moveId = randomUUID();
    try {
      const started = await move(s, target, mode, s.moveId);
      // The move is done: nothing after this may undo it.
      await followUp(s, started.session, member).catch((error: Json) => log(`${address}: moved, but its task or notice was not updated: ${error.message}`));
      return { status: "moved", session: started.session, from: address, cwd: r.cwd, permissionMode: mode };
    } catch (error: Json) {
      // A failed move does not count against the start gap: give the probe's reservation back.
      releaseStart?.(s.moveId);
      // A start that failed after its claim: the old session writes again only once the new one has stopped.
      if (error.stopped) {
        await error.stopped;
        delete r.replacedBy;
        save(s);
      }
      // The caller may have stopped waiting, so the session's log says it too.
      await notice(s, `not moved to ${member}: ${error.message}`).catch(() => {});
      throw error;
    } finally {
      s.sealed = false;
      s.handoff = null;
      s.moveId = null;
      settle();
      // A session still offline keeps its queued input waiting for the restart.
      if (!r.down) {
        s.onRestart?.();
        s.onRestart = undefined;
      }
      if (r.replacedBy) void close(address).catch((error: Json) => log(`${address}: could not close after the move: ${error.message}`));
    }
  }

  // The task follows the thread, and the old session's log names the new one.
  async function followUp(s: Json, session: string, member: string) {
    const { taskId, project, address } = s.record;
    await notice(s, `moved to ${session} (${member})`);
    const task = taskId && openTasks(project, env).list().find((item: Json) => item.id === taskId);
    if (task?.owner === address) await openTasks(project, env).update(taskId, { owner: session });
  }

  /**
   * Runs in the new session's claim step: the old record names its successor. Only the start of the current attempt may
   * claim; a start left over from an earlier attempt or runner may not. A replay after the commit repeats it.
   */
  function takeOver(from: string, address: string, moveId: string) {
    const s = sessions.get(from);
    if (s?.record.replacedBy === address) return;
    if (s?.handoff && s.moveId === moveId) {
      s.record.replacedBy = address;
      return save(s);
    }
    if (s || recordOf(from)?.replacedBy !== address) throw new Error("this start no longer holds the thread's move");
  }

  /** The owned record at address: the live one, else the stored one of a session that ended before this runner booted. */
  function recordOf(address: string): Json {
    return sessions.get(address)?.record ?? [...configs.values()].flatMap((cfg) => listOwned(cfg)).find((r) => r.address === address);
  }

  /** The session that answers for address now: the end of its replacedBy chain, or null when nothing replaced it. */
  function successorOf(address: string): Json {
    let found: Json = null;
    let next = sessions.get(address)?.record.replacedBy;
    for (let hops = 0; next && hops < MAX_HOPS; hops++) {
      const s = sessions.get(next);
      if (!s) break;
      found = s;
      next = s.record.replacedBy;
    }
    return found;
  }

  /** Runs in the replaced session's close step: its undelivered input goes to the successor, once per input. Resolves what did not get there. */
  async function forwardInput(s: Json, workflowId: string, inputs: Json[]): Promise<Json[]> {
    // Runner-made turns (a brief, a pad restart) belong to the old conversation.
    const operator = inputs.filter((input) => !input.system);
    // A move that cut a running turn resends that turn's operator message ahead of the queue; the key keeps a replay of the close step, or a restart mid-move, to one send.
    const resend = s.record.cut?.reason === HANDOFF_CUT ? cutResend(s) : null;
    const all = resend ? [resend, ...operator] : operator;
    if (!all.length) return [];
    const to = heirOf(s.record);
    if (!to) return all;
    if (hasEnded(to)) {
      // Only a direct message wakes a session, and an fyi wakes nothing.
      const wakes = operator.some((input) => input.wake && !input.fyi);
      if (wakes) await startWake(to.project, to.address, operator.flatMap((input) => (input.wake ? [input.wake] : [])));
      const undelivered = wakes ? operator.filter((input) => !input.wake) : operator;
      return resend ? [resend, ...undelivered] : undelivered;
    }
    const lost: Json[] = [];
    // A bus message keeps the key deliver() gives it at the successor, so a redelivery stays one input.
    for (const [i, input] of all.entries()) {
      const dedupe = resend && i === 0 ? `handoff-cut:${workflowId}` : input.wake ? `ntfy:${input.wake.id}:${to.label}` : `handoff:${workflowId}:${i}`;
      await durable.send(to.workflowId, "input", input, { dedupe })
        .catch((error: Json) => {
          log(`${s.record.address}: input not forwarded to ${to.address}: ${error.message}`);
          lost.push(input);
        });
    }
    return lost;
  }

  /** Direct messages to a session replaced before this runner booted go to its successor; false when that one is gone. */
  async function passOn(record: Json, messages: Json[]): Promise<boolean> {
    const to = heirOf(record);
    if (!to) return false;
    if (!hasEnded(to)) {
      const s = sessions.get(to.address);
      if (!s) return false;
      for (const message of messages) await deliver(s, message);
      return true;
    }
    const due = messages.filter((message) => message.priority !== "fyi");
    if (due.length) await startWake(to.project, to.address, due);
    return true;
  }

  const hasEnded = (record: Json) => record.status === "ended" || Boolean(record.closing || sessions.get(record.address)?.closing);

  // The record at the end of the replacedBy chain, in memory or stored; null when a link is gone.
  function heirOf(record: Json): Json {
    let to = record;
    for (let hops = 0; to?.replacedBy && hops < MAX_HOPS; hops++) to = recordOf(to.replacedBy);
    return to && to !== record ? to : null;
  }

  /** At boot: a session whose successor claimed the thread before the runner stopped has only its close left. */
  function closeReplaced() {
    for (const s of sessions.values()) {
      if (s.record.replacedBy && s.record.status !== "ended") void close(s.record.address).catch((error: Json) => log(`${s.record.address}: could not close after the move: ${error.message}`));
    }
  }

  return { recordOf, handoff, takeOver, successorOf, forwardInput, passOn, closeReplaced };
}
