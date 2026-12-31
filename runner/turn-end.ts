// What a turn's end does with its work: the sandbox's commits land on the host worktree, a spawned child's merge into its
// parent's branch, the loose edits are saved beside them (lib/saved-work.ts), and the parent gets the report.
import { EventType } from "@ag-ui/core";
import { sendMessage } from "../lib/messaging.ts";
import { publishEvent } from "./publish.ts";
import { NOTICE } from "./contract.ts";
import { mergeIntoParent } from "../lib/thread-branch.ts";
import { savedNote, saveWork } from "../lib/saved-work.ts";
import { LandingDeferred, track } from "../lib/landing-queue.ts";
import type { SyncBackOpts } from "../lib/sandbox-claims.ts";
import { sessionSandbox } from "../lib/session-box.ts";
import { builderSandbox } from "../lib/builder/state.ts";
import { flushSandbox } from "../lib/sandbox-vm.ts";
import { REPORT_TEXT_MAX, spawnReport } from "../lib/spawn.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records, handles and run results are JSON
type Json = any;

/** The runner's effects a turn's end needs. */
export type TurnEndSeams = {
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  save: (s: Json) => void;
  enqueuePublish: (s: Json, task: () => Promise<Json>) => Promise<Json>;
  hostGit: () => Json;
  rootOf: (project: string) => string;
  /** The runner's clock: a landing's hold is stamped with it, so its watch can say how long the copy has run. */
  now: () => number;
  /** True once the runner stops: from then on no landing starts. */
  stopping: () => boolean;
};

export function createTurnEnd({ env, log, save, enqueuePublish, hostGit, rootOf, now, stopping }: TurnEndSeams) {
  const saving = new Map<string, Promise<void>>();

  // A spawned child's run ended: its parent gets the result as a direct message from the child (lib/spawn.ts spawnReport).
  async function reportToParent(s: Json, finished: Json) {
    const reply = finished?.outcome === "success" ? s.lastReply?.text ?? "" : finished?.message ?? "";
    const text = finished?.merge ? `${finished.merge}\n${reply}` : reply;
    await sendMessage(s.cfg, s.record.parent, spawnReport(s.record.address, finished?.outcome ?? "unknown", text, finished?.saved))
      .catch((error: Json) => log(`spawn report failed: ${error.message}`));
  }

  // Merges a spawned child's commits into the branch it was cut from; a failure becomes the report line, never a throw.
  // An OpenShell child's commits come back to its host worktree first; its branch stays as the sandbox has it (docs/threads.md).
  async function mergeChild(s: Json): Promise<string> {
    const run = hostGit();
    if (!run) return "not merged: git is not installed";
    const boxed = s.record.place === "openshell";
    try {
      if (boxed) {
        if (!s.live?.syncBack) return `not merged: ${s.record.harness} cannot copy sandbox work to the host`;
        await s.live.syncBack();
      }
      if (stopping()) throw new LandingDeferred();
      return await track(mergeIntoParent(run, s.record.cwd, s.record.spawn.mergeInto, { keepBranch: boxed }));
    } catch (error: Json) {
      if (stopping() || error instanceof LandingDeferred) throw error;
      return `not merged: ${error.message}`;
    }
  }

  // An OpenShell session's commits reach its host worktree branch when each turn ends, so the operator lands that branch
  // by name like any worktree session's, or the agent opens its PR with request_pr. Pattern members (land finish), builders
  // and spawned children with a merge target (mergeChild) land their own way; a child on its own branch lands here.
  // Uncommitted work stays in the sandbox; a failure is noted once per distinct reason.
  function landsTurn(s: Json) {
    const r = s.record;
    return r.place === "openshell" && !r.builder && !r.patternRun && !r.spawn?.mergeInto && Boolean(s.live?.syncBack);
  }

  // Idle means the host worktree is current: a turn that will land stays running, and its stop row waits, until settleLanding.
  function holdForLanding(s: Json) {
    if (!s.landsNext || s.landing || s.signal.aborted || !landsTurn(s)) return;
    s.record.status = "running";
    // When the landing began: the watch (runner/landing-watch.ts) reports a copy that runs past half its sync limit.
    s.landingAt = now();
    const landed = new Promise<void>((resolve) => { s.landing = resolve; });
    const aborted = new Promise<void>((resolve) => { s.signal.addEventListener("abort", () => resolve(), { once: true }); });
    void enqueuePublish(s, () => Promise.race([landed, aborted]));
  }

  // Ends the hold whether the landing worked or not. A run that started meanwhile keeps the session running.
  function settleLanding(s: Json) {
    s.landsNext = false;
    // The watch reads neither once the hold is over, so the next landing starts a new span to report on.
    s.landingAt = undefined;
    s.landingNoticedAt = undefined;
    if (!s.landing) return;
    s.landing();
    s.landing = undefined;
    if (s.record.status !== "running" || s.record.run) return;
    s.record.status = "idle";
    save(s);
  }

  async function landTurn(s: Json) {
    const r = s.record;
    if (!landsTurn(s)) return settleLanding(s);
    // On the record until the landing ends, so the next start lands what a stop cut or deferred (landLeft).
    r.landing = true;
    save(s);
    await landCommitsOf(s, (opts) => s.live.syncBack(opts));
  }

  async function landCommitsOf(s: Json, syncBack: (opts: SyncBackOpts) => Promise<number | string | void>) {
    const r = s.record;
    try {
      const landed = await syncBack({ commitsOnly: true }).finally(() => settleLanding(s));
      delete r.landing;
      save(s);
      delete s.landNote;
      if (typeof landed !== "number" || landed < 1) return;
      const branch = (await hostGit()?.(["rev-parse", "--abbrev-ref", "HEAD"], r.cwd))?.stdout.trim();
      const where = branch && branch !== "HEAD" ? `branch ${branch}` : r.cwd;
      await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: `landed ${landed} commit${landed === 1 ? "" : "s"} from the sandbox on ${where}${branch && branch !== "HEAD" ? `; open its PR with: temmo land request ${branch}` : ""}` }));
    } catch (error: Json) {
      if (stopping() || s.ending || error instanceof LandingDeferred) return;
      delete r.landing;
      save(s);
      const note = `not copied to the host worktree yet: ${error.message}`;
      if (s.landNote === note) return;
      s.landNote = note;
      await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: note }));
    }
  }

  /** The sandbox a session's record names. */
  const sandboxOf = (r: Json): string => sessionSandbox(r);

  /**
   * Saves the session's commits and loose edits on the host and notes the result on its record; never throws, and a
   * failure keeps the last good save. One save per session at a time: a second caller waits for the running one.
   */
  function saveSession(s: Json, timeoutMs?: number): Promise<void> {
    const r = s.record;
    if (r.place !== "openshell" || r.builder || r.status === "ended" || !s.savable) return Promise.resolve();
    const running = saving.get(r.address);
    if (running) return running;
    const done = saveWork({ openshell: env.TEMMO_OPENSHELL_BIN || "openshell", env, sandbox: sandboxOf(r), cwd: r.cwd, label: r.label, timeoutMs })
      .then((saved) => { if (saved) r.saved = saved; delete r.saveFailed; }, (error: Json) => {
        r.saveFailed = { at: Date.now(), reason: error.message };
        log(`${r.address}: could not save the sandbox work: ${error.message}`);
      })
      .then(() => { save(s); })
      .finally(() => { saving.delete(r.address); });
    saving.set(r.address, done);
    return done;
  }

  /** Flushes a VM sandbox's files when a turn ends, however it ended; a failure is logged and never fails the turn. */
  async function flushTurn(s: Json) {
    const r = s.record;
    if (r.place !== "openshell") return;
    const name = r.builder ? builderSandbox(r.builder) : sandboxOf(r);
    const failed = await flushSandbox({ openshell: env.TEMMO_OPENSHELL_BIN || "openshell", env, name });
    if (failed) log(`${r.address}: could not flush the files of VM sandbox ${name}: ${failed}`);
  }

  /** Saves a finished turn's work and puts what was saved in the run's result, for the report. */
  async function saveTurn(s: Json, finished: Json) {
    const r = s.record;
    const text = String((finished?.outcome === "success" ? s.lastReply?.text : finished?.message) ?? "");
    r.lastReport = { outcome: finished?.outcome ?? "unknown", text: text.slice(-REPORT_TEXT_MAX) };
    save(s);
    if (!s.savable) return;
    await saveSession(s);
    if (r.spawn) finished.saved = savedNote({ address: r.address, root: rootOf(r.project), sandbox: sandboxOf(r), saved: r.saved, failure: r.saveFailed });
  }

  return { reportToParent, mergeChild, landsTurn, holdForLanding, settleLanding, landTurn, landCommitsOf, saveSession, saveTurn, flushTurn, sandboxOf };
}
