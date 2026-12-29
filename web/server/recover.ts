// Recovers a failed or silent session: what of its sandbox is saved on this machine, Check again, and Continue, which
// starts a new session from the saved work (runner/continue.ts).
import { savedSummary } from "../../lib/saved-work.ts";
import { runnerSocket } from "../../runner/control.ts";
import { stateDir } from "../../lib/config.ts";
import { listOwned } from "../../lib/sessions/registry.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and runner answers are JSON
type Json = any;

// Longer than the runner's one-minute model probe.
const CHECK_TIMEOUT_MS = 90_000;
// A continue may save once more, then create a sandbox.
const CONTINUE_TIMEOUT_MS = 300_000;
const CONTINUE_PROMPT = "Continue this work from where it stopped.";
// Sessions whose Continue is starting, so a second page or tab cannot start another one.
const starting = new Set<string>();

type Recovery = {
  target: string;
  /** The runner's record of the session, open or ended. */
  record: Json;
  env: NodeJS.ProcessEnv;
  runner: Json;
  reject: (status: number, message: string) => never;
  succeed?: (from: string, session: string) => Promise<void>;
};

/** What a failed or offline sandboxed session has saved, for its notice; {} for any other session. */
export function savedView(record: Json, offline: boolean): Json {
  if (!record || record.place !== "openshell" || record.builder || record.patternRun) return {};
  if (!offline && (record.status === "running" || record.lastReport?.outcome !== "error")) return {};
  const { saved, saveFailed } = record;
  return { savedWork: {
    ...(saved ? { text: savedSummary(saved), at: saved.at } : {}),
    ...(saveFailed ? { failed: String(saveFailed.reason).slice(0, 300) } : {}),
  } };
}

/** Runs Check again or Continue on a session and answers with the HTTP status and body for the page. */
export async function recoverSession(action: string, { target, record, env, runner, reject, succeed }: Recovery): Promise<[number, Json]> {
  const unavailable = () => reject(503, "The session runner is unavailable");
  const socket = runnerSocket(env);
  if (action === "check") {
    if (!record || record.status === "ended") reject(404, "Select a session the runner holds");
    const result = await runner({ socket, timeoutMs: CHECK_TIMEOUT_MS }).check(target).catch(unavailable);
    if (result.status !== 200) reject(result.status ?? 502, result.body?.error || "The runner refused the check");
    return [200, { ...result.body, status: result.body.status === "online" ? "Online" : "Still offline" }];
  }
  if (!record) reject(404, "Select a session the runner started");
  async function startContinue(): Promise<Json> {
    // The runner's record of the session it opens for a continue names it while the session opens and stays after it
    // opened, past this server's memory: a second click after a restart is refused where the queue no longer sees it.
    const cfg = { stateDir: stateDir(env), project: record.project, peer: record.harness, peers: [] };
    if (listOwned(cfg).some((owned: Json) => owned.continues === target && owned.status !== "ended")) {
      return { status: 409, body: { error: "A new session from this one is already starting or open" } };
    }
    const client = runner({ socket, timeoutMs: CONTINUE_TIMEOUT_MS });
    const queue = await client.queuedStarts();
    if (queue.body?.starts?.some((entry: Json) => entry.continues === target)) return { status: 409, body: { error: "A new session from this one already waits in the queue" } };
    return client.start({ project: record.project, harness: record.harness, prompt: CONTINUE_PROMPT, place: "openshell", continue: target, system: false, ...(record.model ? { model: record.model } : {}) });
  }
  if (starting.has(target)) reject(409, "A new session is already starting from this one");
  starting.add(target);
  const result = await startContinue()
    .catch(unavailable)
    .finally(() => { starting.delete(target); });
  // At a harness or model limit the runner queues the start; the thread sync places it when it opens.
  if (result.status === 202) return [202, result.body];
  if (result.status !== 201) reject(result.status ?? 502, result.body?.error || "The runner refused the start");
  await succeed?.(target, result.body.session);
  return [201, result.body];
}
