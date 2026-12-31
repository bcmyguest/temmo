// A setting the operator just changed, shown over the server's state until the server answers for it.
import { useCallback, useRef, useState } from "react";
import { afkAfter, type AfkChange } from "@/lib/afk-state";
import type { Thread } from "@/lib/thread-groups";
import { SAVING } from "./action-notice";

type Json = Record<string, any>; // oxlint-disable-line typescript/no-explicit-any -- the stream's state is untyped JSON
type Held = { id: number; apply: (data: Json) => Json; savedOver?: Json };

/** A thread as it will be once the change is stored; undefined for an op the state shows nothing of. */
function threadAfter(payload: Json): ((thread: Thread) => Thread) | undefined {
  switch (payload.op) {
    case "rename": return thread => ({ ...thread, title: payload.title });
    case "status": return thread => ({ ...thread, status: payload.status });
    case "pin": return thread => ({ ...thread, pinned: payload.pinned });
    case "archive": return thread => ({ ...thread, status: "archived" });
    case "listen": return thread => ({ ...thread, listeners: [...(thread.listeners ?? []).filter(item => item.session !== payload.session), { session: payload.session, listening: payload.on }] });
    default: return undefined;
  }
}

/** What each change makes of the state; undefined for an action whose result only the server knows. */
export function expectedState(path: string, payload: Json): ((data: Json) => Json) | undefined {
  if (path === "alerts") return data => ({ ...data, alerts: payload.level });
  if (path === "afk") return data => ({ ...data, ...afkAfter({ mode: data.mode, scope: data.afkScope, afk: data.afk }, payload as AfkChange, Date.now()) });
  if (path === "model") return data => ({ ...data, agents: data.agents.map((agent: Json) =>
    agent.id === payload.target && agent.modelControl ? { ...agent, modelControl: { ...agent.modelControl, current: payload.model } } : agent) });
  if (path === "move-task") return data => data.project !== payload.project || !data.tasks?.tasks ? data
    : { ...data, tasks: { ...data.tasks, tasks: data.tasks.tasks.map((task: Json) => task.id === payload.id ? { ...task, status: payload.status } : task) } };
  const change = path === "thread" ? threadAfter(payload) : undefined;
  if (change) {
    const ids: string[] = payload.threads ?? [payload.thread];
    return data => ({ ...data, threads: data.threads?.map((thread: Thread) => ids.includes(thread.id) ? change(thread) : thread) });
  }
  return undefined;
}

/**
 * `shown` is the server's state with the changes still being saved. `hold` shows what an action will change until `sent`
 * resolves: a refusal drops it at once, and a saved one stays until the stream sends a newer state than it was saved over.
 */
export function useExpected<T extends Json>(data: T, say: (text: string) => void) {
  const [held, setHeld] = useState<Held[]>([]);
  const latest = useRef(data), count = useRef(0);
  latest.current = data;
  const hold = useCallback(async <R extends { ok: boolean }>(path: string, payload: Json, sent: Promise<R>): Promise<R> => {
    const apply = expectedState(path, payload);
    if (!apply) return sent;
    const id = ++count.current;
    setHeld(list => [...list, { id, apply }]);
    say(SAVING);
    const result = await sent;
    setHeld(list => result.ok ? list.map(item => item.id === id ? { ...item, savedOver: latest.current } : item) : list.filter(item => item.id !== id));
    return result;
  }, [say]);
  const live = held.filter(item => !item.savedOver || item.savedOver === data);
  if (live.length !== held.length) setHeld(live);
  return { shown: live.reduce<Json>((state, item) => item.apply(state), data) as T, hold };
}
