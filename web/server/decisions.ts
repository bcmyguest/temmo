// Publishes the operator's answer to an approval or question once: a failed tap may be repeated, a second answer is refused.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isGithubLogin } from "../../lib/config.ts";
import { APPROVAL_ID, END_REASONS } from "../../lib/approvals.ts";
import { parseEnvelope, publish } from "../../lib/messaging.ts";
import { readReply } from "../../lib/operator.ts";
import { CLOSED_REQUEST } from "../lib/a2ui.js";

// oxlint-disable-next-line typescript/no-explicit-any -- projects and bus events are untyped here, as in ui.ts
type Json = any;
type Read = (value: string) => Json;

const REPLY_TITLE = /^Reply from operator \(([^)]+)\)$/;
const ANSWERED = ["allowed", "denied", "answered"];

const replyTitle = (cfg: Json, by?: string) => "Reply from " + cfg.peer + (by ? ` (${by})` : "");
export const replyBy = (event: Json) => { const by = REPLY_TITLE.exec(event.title || "")?.[1]; return isGithubLogin(by) ? by : undefined; };

const asText: Read = value => value.trim();
// One try of one answer by one person, in the form the bus takes as a publish key: a key reused for other text is another try.
const tryOf = (key: string, reply: string, by?: string) => createHash("sha256").update(JSON.stringify([key, reply, by])).digest("hex").slice(0, 36);

const refuse = () => { throw Object.assign(new Error(CLOSED_REQUEST), { status: 409 }); };

// Outcome of each approval and the answers to each question (with who sent them), from the broadcast topic's replies and end envelopes.
export function outcomes(events: Json) {
  const ends = new Map();
  const endMeta = new Map();
  const replies = new Map();
  const senders = new Map();
  for (const event of events) {
    const match = readReply(event);
    if (match && !match.skipped) {
      if (!replies.has(match.id)) { replies.set(match.id, []); senders.set(match.id, []); }
      replies.get(match.id).push(match.answer);
      senders.get(match.id).push(replyBy(event));
      continue;
    }
    const e = parseEnvelope(event.message);
    if (e?.kind === "approval-end" && APPROVAL_ID.test(e.id as string) && END_REASONS.includes(e.reason as string) && !ends.has(e.id)) {
      ends.set(e.id, e.reason);
      endMeta.set(e.id, e);
    }
  }
  return { ends, endMeta, replies, senders };
}

/** channel lists a project's broadcast events, and outcomes reads their replies and ends. */
export function createDecisions({ channel, outcomes }: { channel: (project: Json) => Json[]; outcomes: (events: Json[]) => { ends: Map<string, string>; replies: Map<string, string[]> } }) {
  // Per project, the tries this process sent under a resend key.
  const tried = new WeakMap<object, Set<string>>();
  const triedIn = (project: Json) => {
    const tries = tried.get(project) ?? new Set<string>();
    tried.set(project, tries);
    return tries;
  };
  // The answers being sent, per project: a repeat of the same try waits for the first and then sees its result.
  const sending = new WeakMap<object, Map<string, Promise<void>>>();
  const sendingIn = (project: Json) => {
    const running = sending.get(project) ?? new Map<string, Promise<void>>();
    sending.set(project, running);
    return running;
  };

  // True when the operator's first valid reply to id is this same answer.
  function recorded(project: Json, id: string, answer: string, by: string | undefined, read: Read, expiresAt: number) {
    const events = channel(project);
    const { ends } = outcomes(events);
    const end = ends.get(id);
    // Closed another way, or expired with no word from the agent: the answer may never have been read.
    if (end ? !ANSWERED.includes(end) : expiresAt && expiresAt < Date.now()) return false;
    for (const event of events) {
      const match = readReply(event);
      // With an operator token, an unverified reply is an agent's and answers nothing.
      if (!match || match.skipped || match.id !== id || !read(match.answer) || (project.cfg.operatorToken && !match.verified)) continue;
      return replyBy(event) === by && isDeepStrictEqual(read(match.answer), read(answer));
    }
    return false;
  }

  /** Runs one resolution of id at a time; an id already closed or being sent is refused. */
  async function resolve(project: Json, id: string, run: (events: Json[], replies: string[]) => Promise<void>) {
    const running = sendingIn(project);
    const events = channel(project);
    const { ends, replies } = outcomes(events);
    if (running.has(id) || ends.has(id)) refuse();
    const done = Promise.withResolvers<void>();
    running.set(id, done.promise);
    try {
      await run(events, replies.get(id) ?? []);
    } finally {
      running.delete(id);
      done.resolve();
    }
  }

  /**
   * Whether this very reply, sent before under the same resend key, is recorded; waits while that try is still going.
   * A reply without a key, or under another one, is a second answer.
   */
  async function sentBefore(project: Json, id: string, reply: string, by: string | undefined, key: string | undefined, read: Read = asText, expiresAt = 0) {
    if (!key || !triedIn(project).has(tryOf(key, reply, by))) return false;
    const running = sendingIn(project);
    while (running.has(id)) await running.get(id);
    return recorded(project, id, reply.slice(`reply ${id} `.length), by, read, expiresAt);
  }

  /** Publishes `reply <id> <answer>`; an id already answered is refused, unless this is the same try sent again. */
  async function publishReply(project: Json, id: string, reply: string, by: string | undefined, { valid = asText, key }: { valid?: Read; key?: string } = {}) {
    const attempt = key && tryOf(key, reply, by);
    // A first try is noted below without an await, so a repeat arriving with it finds it here.
    if (attempt && triedIn(project).has(attempt) && await sentBefore(project, id, reply, by, key, valid)) return;
    await resolve(project, id, async (_events, replies) => {
      if (replies.some(valid)) refuse();
      if (attempt) triedIn(project).add(attempt);
      await publish(project.cfg, project.topic, reply, { title: replyTitle(project.cfg, by), onPublished: project.hub.record, ...(attempt ? { key: attempt } : {}) });
    });
  }

  return { resolve, sentBefore, publishReply };
}
