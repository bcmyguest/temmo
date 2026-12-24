// Publishes the operator's answer to an approval or question once, however many taps ask for it.
import { isDeepStrictEqual } from "node:util";
import { isGithubLogin } from "../../lib/config.ts";
import { publish } from "../../lib/messaging.ts";
import { readReply } from "../../lib/operator.ts";
import { CLOSED_REQUEST } from "../lib/a2ui.js";

// oxlint-disable-next-line typescript/no-explicit-any -- projects and bus events are untyped here, as in ui.ts
type Json = any;
type Read = (value: string) => Json;

const REPLY_TITLE = /^Reply from operator \(([^)]+)\)$/;
const ANSWERED = ["allowed", "denied", "answered"];

const replyTitle = (cfg: Json, by?: string) => "Reply from " + cfg.peer + (by ? ` (${by})` : "");
export const replyBy = (event: Json) => { const by = REPLY_TITLE.exec(event.title || "")?.[1]; return isGithubLogin(by) ? by : undefined; };

const refuse = () => { throw Object.assign(new Error(CLOSED_REQUEST), { status: 409 }); };

/** channel lists a project's broadcast events, and outcomes reads their replies and ends. */
export function createDecisions({ channel, outcomes }: { channel: (project: Json) => Json[]; outcomes: (events: Json[]) => { ends: Map<string, string>; replies: Map<string, string[]> } }) {
  // The answers being sent, per project: a second tap waits for the first and then sees its result.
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

  /** Whether the operator already gave id this same answer, once any tap being sent has finished. */
  async function answered(project: Json, id: string, answer: string, by: string | undefined, read: Read, expiresAt = 0) {
    const running = sendingIn(project);
    while (running.has(id)) await running.get(id);
    return recorded(project, id, answer, by, read, expiresAt);
  }

  /** Publishes `reply <id> <answer>`, unless this same answer is recorded; any other recorded answer, or with once any at all, is refused. */
  async function publishReply(project: Json, id: string, reply: string, by: string | undefined, valid: Read = value => value.trim(), { once = false } = {}) {
    const answer = reply.slice(`reply ${id} `.length);
    const running = sendingIn(project);
    // No await between the last check and resolve, so of two taps one sends and the other waits here.
    while (running.has(id)) await running.get(id);
    if (!once && recorded(project, id, answer, by, valid, 0)) return;
    await resolve(project, id, async (_events, replies) => {
      if (replies.some(valid)) refuse();
      await publish(project.cfg, project.topic, reply, { title: replyTitle(project.cfg, by), onPublished: project.hub.record });
    });
  }

  return { resolve, answered, publishReply };
}
