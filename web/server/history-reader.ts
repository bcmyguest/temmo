import { extname } from "node:path";
import { Worker } from "node:worker_threads";
import { attachmentOf } from "../../lib/attachment-cache.ts";
import { maskCredentials } from "../../lib/redact.ts";
import { historyFile } from "./history.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- events are JSON from the bus
type Json = any;
export type ReadRequest =
  | { type: "events"; topic: string }
  | { type: "prompts"; topic: string; session: string }
  | { type: "ids"; topic: string; ids: string[] }
  | { type: "file"; topics: string[]; file: string; text: boolean };
/** A stored event with its row number, which the read marks count by. */
export type StoredRow = { sequence: number; time: number; payload: string };
type Project = { topic: string; activity: string; receipts: string; inboxes: Map<string, string>; hub: { events: (topic: string) => Json[] } };

/** Reads of whole topics from one bus's stored history, in a worker thread, so that none holds up the server. It starts at the first read. */
export function createHistoryReader(cfg: { stateDir: string; url: string; token?: string }) {
  let worker: Worker | null = null;
  let closed = false;
  let next = 0;
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();

  function fail(error: Error): void {
    worker = null;
    const failed = [...waiting.values()];
    waiting.clear();
    for (const { reject } of failed) reject(error);
  }

  function start(): Worker {
    if (worker) return worker;
    // The built package ships the worker as .js, like this module.
    const started = new Worker(new URL("history-worker" + extname(import.meta.url), import.meta.url), { workerData: historyFile(cfg) });
    started.on("message", ({ id, result, error }) => {
      const job = waiting.get(id);
      waiting.delete(id);
      if (!waiting.size) started.unref();
      if (error) job?.reject(new Error(error)); else job?.resolve(result as never);
    });
    const died = (error: Error) => {
      if (worker !== started) return;
      console.error(maskCredentials(`temmo-ui: history reader died: ${error.message}; the next read starts it again`));
      fail(error);
    };
    started.on("error", died);
    started.on("exit", () => died(new Error("history reader stopped")));
    return worker = started;
  }

  function call<T>(request: ReadRequest): Promise<T> {
    return new Promise((resolve, reject) => {
      if (closed) throw new Error("the history is closed");
      const target = start();
      waiting.set(++next, { resolve, reject });
      target.ref();
      target.postMessage({ id: next, request });
    });
  }

  const parsed = (rows: StoredRow[]): Json[] => rows.map(({ sequence, payload }) => ({ ...JSON.parse(payload), sequence }));

  return {
    events: async (topic: string) => parsed(await call<StoredRow[]>({ type: "events", topic })),
    /** An activity topic's prompts, one session's or all, and each agent's first row of a kind, which names the agent. */
    prompts: async (topic: string, session: string) => parsed(await call<StoredRow[]>({ type: "prompts", topic, session })),
    byId: async (topic: string, ids: string[]) => ids.length ? parsed(await call<StoredRow[]>({ type: "ids", topic, ids })) : [],
    /** Whether an event of these topics carries the attachment file. */
    hasFile: (topics: string[], file: string, text: boolean) => call<boolean>({ type: "file", topics, file, text }),
    async close() {
      closed = true;
      const stopping = worker;
      fail(new Error("the history is closed"));
      await stopping?.terminate();
    },
  };
}
export type HistoryReader = ReturnType<typeof createHistoryReader>;

/** The project whose history holds the attachment: images in chat topics, text in the activity topic. The events in memory are asked first. */
export async function attachmentOwner<P extends Project>(projects: P[], file: string, text: boolean, readerOf: (project: P) => HistoryReader): Promise<P | undefined> {
  const topicsOf = (project: P) => text ? [project.activity] : [project.topic, ...project.inboxes.values()];
  const live = projects.find(project => topicsOf(project).some(topic => project.hub.events(topic).some(event => attachmentOf(event, { text })?.file === file)));
  if (live) return live;
  for (const project of projects) if (await readerOf(project).hasFile(topicsOf(project), file, text)) return project;
  return undefined;
}

/** The stored events behind a conversation's whole chat, by topic: its shared posts, receipts, inboxes and prompts, and the final texts its messages reply to. */
export async function chatEvents(reader: HistoryReader, project: Project, { harness, session }: { harness: string; session: string }, { peers, inbox, replyOf }: {
  peers: (activity: Json[]) => string[]; inbox: (peer: string) => string; replyOf: (event: Json) => string | undefined;
}): Promise<(topic: string) => Json[]> {
  const [shared, receipts, prompts] = await Promise.all([reader.events(project.topic), reader.events(project.receipts),
    harness && !session ? [] : reader.prompts(project.activity, session)]);
  const names = session ? [session.split("#")[0]] : harness ? [harness] : [...new Set([...project.inboxes.keys(), ...peers(prompts)])];
  const inboxes = await Promise.all(names.map(async name => [inbox(name), await reader.events(inbox(name))] as const));
  const replied = [shared, ...inboxes.map(([, events]) => events)].flat().flatMap(event => replyOf(event) ?? []);
  const found = new Map([[project.topic, shared], [project.receipts, receipts], ...inboxes,
    [project.activity, [...prompts, ...await reader.byId(project.activity, [...new Set(replied)])]]]);
  return topic => found.get(topic) ?? [];
}
