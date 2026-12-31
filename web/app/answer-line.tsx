"use client";
// The operator's answers as the cards show them: held buttons, the waiting word, then the result or why nothing was sent.
import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { type Entry, type Json, type Outcome, type Target, answerTarget, answers, itemKey, standing } from "@/lib/answers";
import { readError, readResult, type Read } from "@/lib/action-result";
import { openItems } from "@/lib/attention";
import { subscribeUiEvents } from "@/lib/ui-events";
import { api } from "./chat-api";
import type { Attempt } from "./action-notice";

/** What a card needs to draw its answer; undefined while nobody answered it here. */
export type Sent = {
  locked: boolean; done: boolean; accepted: boolean; choice: string; value?: string;
  /** Props that hold a button without taking its focus. */
  button: (choice?: string) => Record<string, unknown>;
  word: (choice: string) => string | undefined;
  result: ReactNode; problem: ReactNode;
};
type Console = {
  data: Json; ready: boolean; now: number; requested: string; route: { current: string };
  settle: (attempt: Attempt, read: Read, at: string, shown: boolean) => void; hear: (text: string) => void;
};

// A line that replaces the buttons this much later is not the answer the operator just gave.
const FRESH_MS = 1_000;

/** Puts focus back near where it was when the element that held it left the page. */
function keepFocus(node: HTMLElement) {
  const around: HTMLElement[] = [];
  for (let at = node.parentElement; at && at !== document.body; at = at.parentElement) around.push(at);
  requestAnimationFrame(() => {
    const near = document.activeElement === document.body && around.find(item => item.isConnected);
    if (!near) return;
    if (!near.hasAttribute("tabindex")) near.tabIndex = -1;
    near.focus({ preventScroll: true });
  });
}

/** The result where the buttons were, as tall as they were; it takes the focus the pressed button held. */
function Result({ entry }: { entry: Entry }) {
  const line = useRef<HTMLDivElement>(null);
  const { at } = entry;
  useLayoutEffect(() => {
    const node = line.current;
    if (!node) return;
    if (document.activeElement === document.body && Date.now() - at < FRESH_MS) node.focus({ preventScroll: true });
    return () => { if (document.activeElement === node) keepFocus(node); };
  }, [at]);
  return <div ref={line} role="group" aria-label="Your answer" tabIndex={-1} data-answer={entry.phase}
    className="flex min-h-8 w-full min-w-0 items-center text-sm font-medium wrap-anywhere outline-none max-md:min-h-11"><span className="min-w-0">{entry.text}</span></div>;
}

function sentOf(entry: Entry | undefined): Sent | undefined {
  if (!entry) return undefined;
  const { phase, choice, value } = entry;
  const locked = phase !== "failed", sending = phase === "sending";
  const done = locked && !sending;
  return {
    locked, done, accepted: phase === "accepted", choice, value,
    button: name => locked ? { "aria-disabled": true, "data-held": "", "aria-busy": (sending && name === choice) || undefined } : {},
    word: name => sending && name === choice ? entry.word : undefined,
    result: done ? <Result entry={entry}/> : null,
    problem: phase === "failed" ? <p data-action-failure className="text-xs text-destructive wrap-anywhere">{entry.text}</p> : null,
  };
}

/** The first full state the server sends for a stream query. */
function readState(query: string, signal: AbortSignal): Promise<Json> {
  const stop = new AbortController();
  const request = () => fetch("/api/events?frames=agui&rows=1&" + query, { headers: { Accept: "text/event-stream" }, signal: AbortSignal.any([signal, stop.signal]) });
  return new Promise<Json>((resolve, reject) => {
    subscribeUiEvents(request, {
      next: (update: Json) => { if (update.event === "state") resolve(update.data); },
      error: reject, complete: () => reject(new Error("The stream ended")),
    });
  }).finally(() => stop.abort());
}

/** The stream that shows this request and what became of it: the open chat, else its project's board or its session. */
function queryFor({ kind, project }: Target, requested: string, from = "") {
  const board = kind === "task" || kind === "review" || kind === "suspension";
  const open = new URLSearchParams(requested);
  if (!board && open.get("project") === project && (open.has("thread") || open.has("session") || open.get("view") === "activity")) return requested;
  return new URLSearchParams({ project, ...(board ? { view: "board" } : from.includes("#") ? { session: from } : {}) }).toString();
}

/** The waiting list and every card's answer; `answer` sends one, and leaves any other action to `otherwise`. */
export function useAnswers({ data, ready, now, requested, route, settle, hear }: Console) {
  useSyncExternalStore(answers.subscribe, answers.version, answers.version);
  const listed: Json[] = ready ? openItems([...(data.decisions || []), ...(data.taskDecisions || []), ...(data.reviewDecisions || [])], now).sort((a: Json, b: Json) => a.time - b.time) : [];
  const sentTo = (key: string) => key ? sentOf(answers.get(key)) : undefined;
  const answerOf = (item: Json) => sentTo(itemKey(item));
  // A session's run requests are one item, so it leaves once each of them is answered.
  const runsDone = ({ from }: Json) => {
    const runs = (data.runRequests || []).filter((run: Json) => run.session === from && run.status === "pending");
    return runs.length > 0 && runs.every((run: Json) => answers.get(run.id)?.phase === "accepted");
  };
  const waiting = listed.filter(item => item.kind === "RunRequest" ? !runsDone(item) : !answerOf(item)?.done);

  function answer<T>(sent: Attempt, otherwise: (sent: Attempt) => Promise<T>): Promise<Outcome | T> {
    const { path, payload, fallback } = sent;
    const approvalOf = (id: string) => [...(data.messages || []), ...listed].find(item => item.approval?.id === id)?.approval;
    const target = answerTarget(path, payload, approvalOf);
    if (!target) return otherwise(sent);
    const at = requested;
    const from = listed.find(item => itemKey(item) === target.key)?.from;
    const going = answers.send(target, {
      post: signal => api(path, payload, undefined, signal),
      check: async signal => standing(await readState(queryFor(target, at, from), signal), target),
      refusal: result => {
        const read = readResult(path, result, fallback);
        return read.ok ? null : { text: read.why, closed: String(result.status).toLowerCase() === "refused" };
      },
    });
    if (!going) return Promise.resolve({ ok: false });
    hear("");
    return going.then(outcome => {
      const { ok, result, entry } = outcome;
      const here = at === route.current;
      if (ok) settle(sent, { ok: true, text: target.said }, at, here);
      // The server did not do it and closed the request, so its reason outlives the card.
      else if (result) settle(sent, readResult(path, result, fallback), at, here);
      else if (!here && entry) settle(sent, { ok: false, ...readError(path, Object.assign(new Error(entry.text), { status: 409 })) }, at, false);
      else if (entry) hear(entry.text);
      return outcome;
    });
  }
  return { listed, waiting, answerOf, sentTo, answer };
}
