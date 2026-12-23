import { createHash } from "node:crypto";
import { extname } from "node:path";
import { Worker } from "node:worker_threads";
import { historyFile } from "./history.ts";

export type SearchRequest =
  | { type: "search"; query: string; projects: string[] }
  | { type: "around"; project: string; at: string; thread: string; sessions: string[] };
export type SnippetPart = { text: string; hit?: true };
export type SearchHit = { id: string; project: string; time: number; thread: string; session: string; sender: string; parts: SnippetPart[] };
export type FoundMessage = { id: string; time: number; kind: "Message"; sender: string; from: string; to: string; body: string };
/** pending: events of the history not indexed yet, so a caller can say that older messages are still missing. */
type Answer<T> = T & { pending: number };
type Waiting = { resolve: (value: never) => void; reject: (error: Error) => void };

const WORD = /[\p{L}\p{N}]/u;

/** The index query for typed text: every word must match, as a prefix; words in double quotes must match in that order. */
export function ftsQuery(text: string): string {
  return [...text.matchAll(/"([^"]*)"?|([^\s"]+)/g)]
    .filter(([, phrase, word]) => WORD.test(phrase ?? word))
    .map(([, phrase, word]) => phrase === undefined ? `"${word}"*` : `"${phrase}"`)
    .join(" ");
}

/** A snippet whose matches sit between \u0001 and \u0002, as parts. */
export function snippetParts(snippet: string): SnippetPart[] {
  return snippet.split(/\u0001([^\u0002]*)\u0002/).map((text, at) => at % 2 ? { text, hit: true as const } : { text }).filter(part => part.text);
}

/** Message search over one bus's history, answered by a worker thread that starts at the first call or start(). */
export function createSearch(cfg: { stateDir: string; url: string; token?: string }, seeds: string[]) {
  let worker: Worker | null = null;
  let closed = false;
  let next = 0;
  const waiting = new Map<number, Waiting>();

  function fail(error: Error): void {
    worker = null;
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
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
    started.on("message", ({ id, result, error }) => {
      const call = waiting.get(id);
      waiting.delete(id);
      if (!waiting.size) started.unref();
      if (error) call?.reject(new Error(error)); else call?.resolve(result as never);
    });
    started.on("error", error => { if (worker === started) fail(error); });
    started.on("exit", () => { if (worker === started) fail(new Error("search stopped")); });
    started.unref();
    return worker = started;
  }

  function call<T>(request: SearchRequest): Promise<Answer<T>> {
    return new Promise((resolve, reject) => {
      const target = start();
      waiting.set(++next, { resolve, reject });
      // An idle worker never holds the process open; one with a question does.
      target.ref();
      target.postMessage({ id: next, ...request });
    });
  }

  return {
    start,
    search: (query: string, projects: string[]) => call<{ hits: SearchHit[]; more: boolean }>({ type: "search", query, projects }),
    around: (request: Omit<Extract<SearchRequest, { type: "around" }>, "type">) => call<{ messages: FoundMessage[] }>({ type: "around", ...request }),
    async close() {
      closed = true;
      const stopping = worker;
      fail(new Error("search is closed"));
      await stopping?.terminate();
    },
  };
}
