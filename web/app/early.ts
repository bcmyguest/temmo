// The app's first requests, sent while the console's own script still loads. Each answer is used once.
import { selection, streamOf } from "./chat-api";
import { loadFirst } from "./screen-loads";

type Early = { key: string; answer: Promise<Response>; stop: AbortController };

const NO_STORE: RequestInit = { cache: "no-store" };

let account: Promise<Response> | undefined;
let stream: Early | undefined;
let watches: { project: string; answer: Promise<Response> } | undefined;

const askStream = (key: string, signal: AbortSignal) => fetch("/api/events?frames=agui&rows=1&" + key, { headers: { Accept: "text/event-stream" }, signal });

const readWatches = (project: string) => fetch("/api/thread-watch?project=" + encodeURIComponent(project));

/** Asks who is signed in and opens the stream of the screen the address names. The server still decides what each may see. */
export function startEarly() {
  if (typeof window === "undefined") return;
  account = fetch("/api/auth/me", NO_STORE);
  const opened = selection(), key = streamOf(opened).requested, stop = new AbortController();
  stream = { key, stop, answer: askStream(key, stop.signal) };
  loadFirst(opened.level, opened.tab);
  // A thread's bell says at once whether it is set.
  if (opened.project && (opened.level === "thread" || opened.level === "session")) watches = { project: opened.project, answer: readWatches(opened.project) };
  // Whoever takes an answer handles its failure; one nobody takes stays quiet.
  for (const answer of [account, stream.answer, watches?.answer]) answer?.catch(() => {});
}

/** Who is signed in: the early answer once, then a new request each time. */
export function askAccount() {
  const first = account;
  account = undefined;
  return first ?? fetch("/api/auth/me", NO_STORE);
}

/** The project's saved watches: the early answer once if it is for this project and good, otherwise a new one. */
export async function askWatches(project: string) {
  const first = watches;
  watches = undefined;
  const answer = first?.project === project ? await first.answer.catch(() => undefined) : undefined;
  return answer?.ok ? answer : readWatches(project);
}

/** The stream for this key: the early one once if it is for the same screen, otherwise a new one. */
export function openStream(key: string, signal: AbortSignal) {
  const first = stream;
  stream = undefined;
  if (first?.key !== key) { first?.stop.abort(); return askStream(key, signal); }
  signal.addEventListener("abort", () => first.stop.abort(), { once: true });
  return first.answer;
}
