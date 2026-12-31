// The UI server's side of threads (docs/threads.md): a cached list per project, sync of new sessions, and POST /api/thread.
import { isAbsolute, sep } from "node:path";
import { isGithubLogin, listProjects } from "../../lib/config.ts";
import { listOwned, listSessions, type SessionCfg } from "../../lib/sessions/registry.ts";
import { threadClient, type ThreadClientConfig } from "../../lib/thread-routes.ts";
import { THREAD_ID, UNTITLED, leadOf, nextTitle, sessionTitle, threadPlace, threadSessionsOf } from "../../lib/threads.ts";
import { channelClient, type ChannelClient } from "../../lib/thread-channel-store.ts";
import { parseEnvelope } from "../../lib/messaging.ts";
import { attachmentOf } from "../../lib/attachment-cache.ts";
import type { ThreadSeen } from "../../lib/thread-seen.ts";
import type { Attempt } from "../../lib/attempts.ts";
import { cameBack } from "../../lib/thread-closing.ts";

const SYNC_DELAY_MS = 1000;
const OPS = ["list", "get", "create", "rename", "status", "pin", "archive", "attach-pr", "detach-pr", "move-session", "listen", "messages", "seen"];
const ARCHIVE_MAX = 500;
const NO_SEEN: ThreadSeen = { read: () => ({}), mark: (_operator, _thread, at) => at };
const POST_CACHE_MS = 5000;

// oxlint-disable-next-line typescript/no-explicit-any -- threads and op inputs are JSON from the bus and the browser
type Json = any;
type ThreadsCfg = SessionCfg & ThreadClientConfig & { root?: string };
export type ThreadClient = ReturnType<typeof threadClient> & Partial<ChannelClient>;

function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

type OwnedRecords = ReturnType<typeof listOwned>;

// True for a session a person continued from another one; an agent's child stays with its parent.
const continues = (record: OwnedRecords[number]) => Boolean(record.continues) && !record.parent;

/** A thread title from a first prompt: its first line that says what to do, at most 60 characters, as sync gives (docs/threads.md "Naming"). */
export function promptTitle(prompt: unknown): string {
  return sessionTitle({ prompt });
}

/** One channel post event in the chat message shape (web/app/chat-message.jsx), the thread as addressee; null when it is not a post. */
function postMessage(ev: Json): Json | null {
  const envelope = parseEnvelope(ev?.message);
  if (!envelope || envelope.kind !== "msg" || typeof envelope.body !== "string") return null;
  const from = envelope.session ? `${envelope.from}#${envelope.session}` : envelope.from;
  const attachment = attachmentOf(ev);
  return {
    id: String(ev.id), time: Number(ev.time), kind: "Message", sender: from, from, to: "all", body: envelope.body,
    ...(attachment ? { attachment } : {}),
    ...(envelope.from === "operator" && isGithubLogin(envelope.by) ? { by: envelope.by } : {}),
  };
}

/** Each thread with its stored listening settings, `listeners: [{session, listening}]`; unchanged when they are unknown. */
function withListeners(threads: Json[], listeners: Json[] | null | undefined): Json[] {
  if (!Array.isArray(listeners)) return threads;
  return threads.map(thread => ({
    ...thread,
    listeners: listeners.filter(l => l.thread === thread.id).map(l => ({ session: l.session, listening: l.listening })),
  }));
}

/** Threads of one project: list() is the cached snapshot value; sync() posts unassigned sessions to the bus. */
export function projectThreads(cfg: ThreadsCfg, { env = process.env, broadcast = () => {}, client = { ...threadClient(cfg), ...channelClient(cfg) }, delayMs = SYNC_DELAY_MS, prompts = () => new Map(), seen = NO_SEEN }: {
  env?: NodeJS.ProcessEnv; broadcast?: () => void; client?: ThreadClient; delayMs?: number; prompts?: () => Map<string, string>; seen?: ThreadSeen;
} = {}) {
  let threads: Json[] = [];
  const postCache = new Map<string, { at: number; value: { lastPostAt: number | null; ownPostAt: number | null } }>();
  let available = true;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;
  const root = (): string => listProjects(env).find(entry => entry.project === cfg.project)?.root || cfg.root || "";

  /** The newest post's time when another peer wrote it, else null: the operator's own posts count as read (docs/threads.md "Unread"). */
  async function newestPost(id: string): Promise<{ lastPostAt: number | null; ownPostAt: number | null }> {
    const none = { lastPostAt: null, ownPostAt: null };
    if (!client.messages) return none;
    const cached = postCache.get(id);
    if (cached && Date.now() - cached.at < POST_CACHE_MS) return cached.value;
    try {
      const page = await client.messages(id, { limit: 1 });
      const ev = page.events?.at(-1);
      const item = ev ? postMessage(ev) : null;
      const value = !item ? none
        : String(item.from).split("#")[0] === "operator" ? { lastPostAt: null, ownPostAt: item.time }
        : { lastPostAt: item.time, ownPostAt: null };
      postCache.set(id, { at: Date.now(), value });
      return value;
    } catch {
      return none;
    }
  }

  /** The threads as one operator sees them: each carries that operator's last-opened time (seenAt). */
  function listFor(operator = "operator"): Json[] {
    const seenAt = seen.read(operator);
    return threads.map(thread => ({ ...thread, seenAt: seenAt[thread.id] ?? null }));
  }

  async function refresh(): Promise<void> {
    try {
      // Archived threads stay listed: the sidebar keeps them in its collapsed Archived group.
      const listed = await client.list(cfg.project, { archived: true });
      if (!Array.isArray(listed)) return;
      available = true;
      const base = root();
      const placed = await Promise.all(listed.map(async thread => ({
        ...thread, place: threadPlace(thread.worktree, base),
        ...(thread.status === "archived" ? { lastPostAt: null, ownPostAt: null } : await newestPost(thread.id)),
      })));
      const next = withListeners(placed, await client.listeners?.(cfg.project).catch(() => null));
      if (JSON.stringify(next) !== JSON.stringify(threads)) {
        threads = next;
        broadcast();
      }
    } catch (error) {
      // 404: the bus runs a store without threads; other errors keep the last list.
      if ((error as { status?: number }).status === 404) available = false;
    }
  }

  // A thread whose lead was replaced (runner/handoff.ts) follows its new session, also when no caller waited for the move.
  // The replaced session ends only after its move is final.
  // A session that continues another one (runner/continue.ts) joins its thread the first time it is seen in none, so a
  // start that waited in the queue gets there too and a later move by a person stands. An attempt of a comparison
  // (lib/attempts.ts) joins the comparison's thread the same way.
  async function followMoves(owned: OwnedRecords): Promise<void> {
    const next = new Map(owned.flatMap(record => (record.replacedBy && record.status === "ended" ? [[record.address, record.replacedBy as string]] : [])) as [string, string][]);
    const placed = new Set(threads.flatMap(thread => thread.sessions));
    const continued = owned.filter(record => continues(record) && !["starting", "ended"].includes(record.status) && !placed.has(record.address));
    const attempts = owned.filter(record => record.attempt && record.status !== "starting" && !placed.has(record.address));
    if (!next.size && !continued.length && !attempts.length) return;
    const all: Json[] = await client.list(cfg.project, { archived: true });
    for (const record of continued) {
      if (!all.some(thread => thread.sessions?.includes(record.address))) await join(String(record.continues), record.address as string).catch(() => {});
    }
    for (const record of attempts) {
      if (!all.some(thread => thread.sessions?.includes(record.address))) await joinAttempt((record.attempt as Attempt).of, record.address as string).catch(() => {});
    }
    for (const thread of all) {
      for (let from = leadOf(thread), to = next.get(from); to; from = to, to = next.get(from)) {
        next.delete(from);
        await join(from, to).catch(() => {});
      }
    }
  }

  async function syncNow(): Promise<void> {
    if (!available) return;
    try {
      const owned = listOwned(cfg);
      await followMoves(owned);
      // A continue or an attempt still opening waits for its claim, which puts it in its thread.
      const opening = new Set(owned.filter(record => (continues(record) || record.attempt) && record.status === "starting").map(record => record.address));
      // Sessions of a thread without a worktree go too: the sync gives the thread their folder.
      const known = new Set(threads.filter(thread => thread.worktree).flatMap(thread => thread.sessions));
      const base = root();
      const registered = listSessions(cfg);
      // New work in a thread that closed by itself brings it back.
      for (const thread of cameBack(threads, registered)) await client.update(thread.id, { status: "active" });
      const all = threadSessionsOf({ sessions: registered, owned, root: base, prompts: prompts() });
      // A known lead goes too when its thread's title would change, so the sync renames the thread.
      const byAddress = new Map(all.map(session => [session.address, session]));
      const retitle = new Set(threads.flatMap(thread => {
        const lead = byAddress.get(leadOf(thread));
        return lead && nextTitle(thread, lead, base) !== null ? [lead.address] : [];
      }));
      const sessions = all.filter(session => !opening.has(session.address) && !known.has(session.address) || retitle.has(session.address));
      if (sessions.length) await client.sync({ project: cfg.project, root: base, sessions });
    } catch { /* the next registry change retries */ }
    await refresh();
  }

  /** Debounced: hook writes touch the registry on every event, so one sync runs per quiet second. */
  function sync(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      running = (running || Promise.resolve()).then(syncNow, syncNow);
    }, delayMs);
    timer.unref?.();
  }

  async function own(id: unknown): Promise<Json> {
    if (typeof id !== "string" || !THREAD_ID.test(id)) reject(400, "Invalid thread");
    const thread = await client.get(id);
    if (thread.project !== cfg.project) reject(404, "Unknown thread");
    return thread;
  }

  /** The thread a start runs in: its worktree as the start folder, or null for a new thread. */
  async function startIn(id: unknown): Promise<Json> {
    if (id === undefined || id === null || id === "") return null;
    const thread = await own(id);
    const base = root();
    if (!thread.worktree || !isAbsolute(thread.worktree) || (thread.worktree !== base && !thread.worktree.startsWith(base + sep))) {
      reject(409, "The thread's worktree is outside the project");
    }
    return thread;
  }

  /** Attaches a started session to its thread, creating one titled from the prompt when none was named. */
  async function claim(session: unknown, { thread, prompt }: { thread?: Json; prompt?: string } = {}): Promise<Json> {
    if (!available || typeof session !== "string") return null;
    try {
      const purpose = promptTitle(prompt);
      const target = thread || await client.create({ project: cfg.project, title: purpose || UNTITLED, ...(purpose ? { purpose } : {}) });
      const joined = await client.moveSession(target.id, session);
      await refresh();
      return joined;
    } catch {
      // A start never fails because the thread store is down; the next sync assigns the session.
      return null;
    }
  }

  /** Puts an attempt in its comparison's thread, where posts to the thread do not reach it: attempts work apart. */
  async function joinAttempt(id: string, session: string): Promise<void> {
    await client.moveSession(id, session);
    await client.setListening?.(id, session, false);
  }

  // False when no thread holds the replaced session.
  async function join(from: string, session: string): Promise<boolean> {
    const thread = (await client.list(cfg.project, { archived: true })).find((item: Json) => item.sessions?.includes(from));
    if (!thread) return false;
    await client.moveSession(thread.id, session);
    if (leadOf(thread) === from) await client.update(thread.id, { leadSession: session });
    return true;
  }

  /** Puts the session that took over from another one in its thread, as lead when the old one led; a store failure leaves it to the next sync. */
  async function succeed(from: string, session: string): Promise<void> {
    if (!available) return;
    try {
      if (!await join(from, session)) return sync();
      await refresh();
    } catch { sync(); }
  }

  async function handle(input: Json, { operator = "operator" }: { operator?: string } = {}): Promise<Json> {
    const { op, thread: id } = input;
    if (!OPS.includes(op)) reject(400, "Unknown thread op");
    if (!available) reject(503, "Threads need the postgres bus store");
    // A read: the thread's channel posts, oldest first, in the chat message shape; it skips the write ops' refresh.
    if (op === "messages") {
      const thread = await own(id);
      if (!client.messages) reject(503, "Threads need the postgres bus store");
      const page = await client.messages(id, {
        ...(input.since ? { since: input.since } : {}),
        ...(input.limit !== undefined && input.limit !== null ? { limit: input.limit } : {}),
      });
      const messages = (page.events || []).flatMap((ev: Json) => { const item = postMessage(ev); return item ? [item] : []; });
      return { thread: id, title: thread.title, messages, more: page.more === true };
    }
    let result: Json;
    if (op === "list") result = { threads: await client.list(cfg.project, { archived: input.archived === true }) };
    else if (op === "create") {
      const { title, worktree, branch, baseRef, parentThreadId } = input;
      if (parentThreadId !== undefined && parentThreadId !== null) await own(parentThreadId);
      result = await client.create({ project: cfg.project, title, worktree, branch, baseRef, parentThreadId, ...(title ? { titleSource: "operator" } : {}) });
    } else if (op === "archive") {
      const ids = input.threads;
      if (!Array.isArray(ids) || !ids.length || ids.length > ARCHIVE_MAX) reject(400, `threads must list 1-${ARCHIVE_MAX} threads`);
      for (const each of ids) await own(each);
      for (const each of ids) await client.update(each, { status: "archived" });
      result = { archived: ids.length };
    } else {
      await own(id);
      if (op === "get") result = await client.get(id);
      else if (op === "rename") result = await client.update(id, { title: input.title });
      else if (op === "status") result = await client.update(id, { status: input.status });
      else if (op === "pin") result = await client.update(id, { pinned: input.pinned });
      else if (op === "attach-pr") result = await client.attachPr(id, input.pr || {});
      else if (op === "detach-pr") result = await client.detachPr(id, input.pr);
      else if (op === "move-session") {
        if (!listSessions(cfg).some(session => session.id === input.session) && !listOwned(cfg).some(record => record.address === input.session)) {
          reject(404, "Unknown session");
        }
        result = await client.moveSession(id, input.session);
      } else if (op === "listen") {
        if (input.on !== true && input.on !== false && input.on !== null) reject(400, "on must be true, false or null");
        if (!client.setListening) reject(503, "Threads need the postgres bus store");
        if (!listSessions(cfg).some(session => session.id === input.session) && !listOwned(cfg).some(record => record.address === input.session)) {
          reject(404, "Unknown session");
        }
        result = await client.setListening(id, input.session, input.on);
      } else if (op === "seen") {
        result = { thread: id, seenAt: seen.mark(operator, id, Date.now()) };
      }
    }
    await refresh();
    return result;
  }

  // channels: the bus client a thread-channel post resolves its listeners with, or null when the store has none.
  const channels = client.channel && client.setListening && client.messages && client.listeners ? client as ChannelClient : null;
  return { list: listFor, refresh, sync, startIn, claim, joinAttempt, succeed, handle, channels, client, close: () => clearTimeout(timer) };
}
