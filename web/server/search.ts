import { createHash } from "node:crypto";
import { extname } from "node:path";
import { Worker } from "node:worker_threads";
import { maskCredentials } from "../../lib/redact.ts";
import { historyFile } from "./history.ts";

export type SearchRequest =
  | { type: "search"; query: string; projects: string[] }
  | { type: "around"; project: string; at: string; thread: string; sessions: string[] };
export type SnippetPart = { text: string; hit?: true };
export type SearchHit = { id: string; project: string; time: number; thread: string; session: string; sender: string; parts: SnippetPart[] };
export type FoundMessage = { id: string; time: number; kind: "Message"; sender: string; from: string; to: string; body: string };
/** pending: events of the history not indexed yet, so a caller can say that older messages are still missing. */
type Answer<T> = T & { pending: number };
type Job = { request: SearchRequest; signal?: AbortSignal; resolve: (value: never) => void; reject: (error: Error) => void };

// The characters the index's tokenizer keeps in a word; all others separate words.
const WORDS = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;
// Each word costs a pass over the index: 100 one-letter words took 5 s.
const WORDS_MAX = 12;
// What a search that a newer one replaced resolves to; nobody reads it.
const REPLACED = { hits: [], messages: [], more: false, pending: 0 };

/** The index query for typed text: every word must match, as a prefix; words in double quotes must match in that order. Words past WORDS_MAX are dropped. */
export function ftsQuery(text: string): string {
  const terms = new Set<string>();
  let left = WORDS_MAX;
  for (const [, phrase, word] of text.matchAll(/"([^"]*)"?|([^\s"]+)/g)) {
    const words = ((phrase ?? word).match(WORDS) ?? []).slice(0, left);
    const term = `"${words.join(" ")}"${phrase === undefined ? "*" : ""}`;
    if (!words.length || terms.has(term)) continue;
    terms.add(term);
    left -= words.length;
  }
  return [...terms].join(" ");
}

/** A snippet whose matches sit between \u0001 and \u0002, as parts. */
export function snippetParts(snippet: string): SnippetPart[] {
  return snippet.split(/\u0001([^\u0002]*)\u0002/).map((text, at) => at % 2 ? { text, hit: true as const } : { text }).filter(part => part.text);
}

/** Message search over one bus's history, answered by a worker thread that starts at the first call or start(). */
export function createSearch(cfg: { stateDir: string; url: string; token?: string }, seeds: string[]) {
  let worker: Worker | null = null;
  let closed = false;
  // The worker holds one question at a time; the rest wait here, where a replaced one can still be dropped.
  let running: Job | null = null;
  let queue: Job[] = [];

  function fail(error: Error): void {
    worker = null;
    const failed = [...running ? [running] : [], ...queue];
    running = null;
    queue = [];
    for (const { reject } of failed) reject(error);
  }

  function start(): Worker {
    if (closed) throw new Error("search is closed");
    if (worker) return worker;
    const source = historyFile(cfg);
    // A changed secret must be masked in text indexed before it, so it renames the index's contents.
    const stamp = createHash("sha256").update(JSON.stringify([...seeds].sort())).digest("hex");
    // The built package ships the worker as .js, like this module.
    const started = new Worker(new URL("search-worker" + extname(import.meta.url), import.meta.url), {
      workerData: { source, file: source.replace(/\.sqlite$/, ".search.sqlite"), seeds, stamp },
    });
    started.on("message", ({ result, error }) => {
      const job = running;
      running = null;
      if (error) job?.reject(new Error(error)); else job?.resolve(result as never);
      ask();
    });
    // A crash fires both events, and close() neither: died() clears the worker, so one death logs one line.
    const died = (error: Error) => {
      if (worker !== started) return;
      console.error(maskCredentials(`temmo-ui: search worker died: ${error.message}; the next search starts it again`));
      fail(error);
    };
    started.on("error", died);
    started.on("exit", () => died(new Error("search stopped")));
    started.unref();
    return worker = started;
  }

  /** Gives the worker the next question still wanted. An idle worker never holds the process open; one with a question does. */
  function ask(): void {
    if (running) return;
    let job = queue.shift();
    while (job?.signal?.aborted) {
      job.resolve(REPLACED as never);
      job = queue.shift();
    }
    if (!job) { worker?.unref(); return; }
    const target = start();
    running = job;
    target.ref();
    target.postMessage(job.request);
  }

  function call<T>(request: SearchRequest, signal?: AbortSignal): Promise<Answer<T>> {
    return new Promise((resolve, reject) => {
      if (closed) throw new Error("search is closed");
      queue.push({ request, signal, resolve, reject });
      ask();
    });
  }

  return {
    start,
    /** signal: aborted once a newer search replaces this one, which then does not run. */
    search: (query: string, projects: string[], signal?: AbortSignal) => call<{ hits: SearchHit[]; more: boolean }>({ type: "search", query, projects }, signal),
    around: (request: Omit<Extract<SearchRequest, { type: "around" }>, "type">) => call<{ messages: FoundMessage[] }>({ type: "around", ...request }),
    async close() {
      closed = true;
      const stopping = worker;
      fail(new Error("search is closed"));
      await stopping?.terminate();
    },
  };
}
