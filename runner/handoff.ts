// Moves a solo thread to another harness or model: the old session stops, a new one opens in the same folder with the
// brief, the pad and a transcript digest, and takes over the old one's address and queued input.
//
// One writer at a time: the old handle closes before the new session opens, and `s.handoff` keeps the old workflow from
// starting a turn until the move settles. The move commits when the new session's claim step sets `replacedBy` on the old
// record; before that a failure or a runner restart leaves the old session usable, after it the old session only closes.
import { validateMember } from "../lib/catalog/teams.ts";
import { parseHarnessModel } from "../lib/harness.ts";
import { canMove, handoffNote } from "../lib/handoff.ts";
import { saferMode } from "../lib/permission-default.ts";
import { activityDigest, digestTranscript } from "../lib/reflect.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { isProjectPaused, PROJECT_PAUSED } from "../lib/project-pause.ts";
import { openTasks } from "../lib/tasks.ts";
import { permissionSettings } from "./contract.ts";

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
  cutRun: (s: Json, runId: string | null, reason: string) => Promise<Json>;
  sessionPad: (s: Json) => Promise<string>;
  /** The prompt the thread started with, or "". */
  brief: (s: Json) => Promise<string>;
  notice: (s: Json, text: string) => Promise<void>;
  startWake: (project: string, address: string, messages: Json[]) => Promise<string | null>;
};

export const HANDOFF_CUT = "moved to another model by the operator";
const DIGEST_MAX = 10_000;
const MAX_HOPS = 20;

const fail: (status: number, message: string) => never = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createHandoff({ env, log, durable, sessions, configs, adapterOf, openshellStarts, find, save, start, close, liveHandle, cutRun, sessionPad, brief, notice, startWake }: HandoffSeams) {
  // Why this session cannot move now, or "".
  function refusal(s: Json): string {
    const r = s.record;
    if (r.status === "ended" || s.closing || r.closing) return `${r.address} has ended`;
    if (r.patternRun) return `${r.address} is a team role; switch its model on the run`;
    if (!canMove(r)) return `${r.address} works for another agent; only a thread you started can move`;
    if (isProjectPaused(configs.get(r.project))) return PROJECT_PAUSED;
    if (s.woken) return `${r.address} is answering a message and closes after it`;
    if (s.handoff) return `${r.address} is already moving to another model`;
    if (s.switchingModel || s.compacting || s.openingPr) return `${r.address} is busy with another action; try again when it ends`;
    // A stalled turn is offline with its run open: the move cuts it, as a restart does.
    if (r.down && r.run) return "";
    if (r.status === "running") return `${r.address} is in a turn; stop it or wait for it to end`;
    return s.turning ? `${r.address} is finishing its turn; try again in a moment` : "";
  }

  async function transcript(s: Json): Promise<string> {
    const { harness, nativeId, cwd, address } = s.record;
    try {
      const { digest } = digestTranscript(harness, { nativeId, cwd, env, maxChars: DIGEST_MAX });
      if (digest) return digest;
    } catch (error: Json) { log(`${address}: transcript unreadable: ${error.message}`); }
    // A sandboxed session's transcript stays in its sandbox; its published activity is on the bus.
    await s.publishing;
    return activityDigest(s.cfg, address, { maxChars: DIGEST_MAX }).catch(() => "");
  }

  // Stops the old session's process with its work on the host worktree. A sandbox that cannot land refuses the move first.
  async function stopOld(s: Json) {
    const r = s.record;
    while (s.resuming) await s.resuming.catch(() => {});
    const stalled = r.down && r.run?.id;
    if (r.place === "openshell") {
      const handle = await liveHandle(s).catch((error: Json) => fail(409, `could not reach the sandbox: ${error.message}`));
      if (stalled) await handle.interrupt().catch(() => {});
      await handle.syncBack?.({ commitsOnly: true }).catch((error: Json) => fail(409, `the sandbox work did not reach the worktree: ${error.message}`));
    }
    s.sealed = true;
    while (s.resuming) await s.resuming.catch(() => {});
    const live = s.live;
    s.live = null;
    delete r.down;
    save(s);
    const landed = await live?.close();
    if (stalled) {
      await cutRun(s, stalled, HANDOFF_CUT);
      s.finished.set(stalled, { outcome: "cancelled", cut: true });
      s.wake();
    }
    if (landed === false) fail(409, "the sandbox did not hand its work to the worktree; the runner log says why");
    return Boolean(stalled);
  }

  async function move(s: Json, target: Json, permissionMode: string) {
    const r = s.record;
    const cut = await stopOld(s);
    const context = handoffNote({ from: r.address, model: r.model, cut, pad: await sessionPad(s), digest: await transcript(s) });
    return start({
      project: r.project, harness: target.harness, ...(target.model ? { model: target.model } : {}), place: r.place, permissionMode,
      prompt: await brief(s) || "Continue this thread.", ...(typeof r.codeMode === "boolean" ? { codeMode: r.codeMode ? "on" : "off" } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.padOff ? { pad: false } : {}),
    }, undefined, { worktree: r.cwd, from: r.address, context });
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
    try {
      const started = await move(s, target, mode);
      const task = r.taskId && openTasks(r.project, env).list().find((item: Json) => item.id === r.taskId);
      if (task?.owner === address) await openTasks(r.project, env).update(r.taskId, { owner: started.session }).catch((error: Json) => log(`${address}: task owner not moved: ${error.message}`));
      await notice(s, `moved to ${started.session} (${member})`);
      return { status: "moved", session: started.session, from: address, cwd: r.cwd, permissionMode: mode };
    } catch (error: Json) {
      // A start that timed out just after its claim is cancelled: wait until it stopped before the old session writes again.
      if (r.replacedBy) {
        await error.stopped;
        delete r.replacedBy;
        save(s);
      }
      throw error;
    } finally {
      s.sealed = false;
      s.handoff = null;
      settle();
      s.onRestart?.();
      s.onRestart = undefined;
      if (r.replacedBy) void close(address).catch((error: Json) => log(`${address}: could not close after the move: ${error.message}`));
    }
  }

  /** Runs in the new session's claim step: the old record names its successor. A replay after the commit repeats it. */
  function takeOver(from: string, address: string) {
    const s = sessions.get(from);
    if (s?.record.replacedBy === address) return;
    if (s?.handoff) {
      s.record.replacedBy = address;
      return save(s);
    }
    const stored = [...configs.values()].flatMap((cfg) => listOwned(cfg)).find((r) => r.address === from) as Json;
    if (stored?.replacedBy !== address) throw new Error("the runner stopped while the thread moved");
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

  /** Runs in the replaced session's close step: its undelivered input goes to the successor, once per input. */
  async function forwardInput(s: Json, workflowId: string, inputs: Json[]) {
    const to = successorOf(s.record.address);
    // Runner-made turns (a brief, a pad restart) belong to the old conversation.
    const operator = inputs.filter((input) => !input.system);
    if (!to || !operator.length) return;
    if (to.record.status === "ended") {
      const messages = operator.flatMap((input) => (input.wake ? [input.wake] : []));
      if (messages.length) await startWake(s.record.project, to.record.address, messages);
      return;
    }
    // A bus message keeps the key deliver() gives it at the successor, so a redelivery stays one input.
    for (const [i, input] of operator.entries()) {
      await durable.send(to.workflowId, "input", input, { dedupe: input.wake ? `ntfy:${input.wake.id}:${to.record.label}` : `handoff:${workflowId}:${i}` });
    }
  }

  /** At boot: a session whose successor claimed the thread before the runner stopped has only its close left. */
  function closeReplaced() {
    for (const s of sessions.values()) {
      if (s.record.replacedBy && s.record.status !== "ended") void close(s.record.address).catch((error: Json) => log(`${s.record.address}: could not close after the move: ${error.message}`));
    }
  }

  return { handoff, takeOver, successorOf, forwardInput, closeReplaced };
}
