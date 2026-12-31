// A setting the operator just changed, shown over the server's state until the server answers for it.
import { useCallback, useRef, useState } from "react";

type Json = Record<string, any>; // oxlint-disable-line typescript/no-explicit-any -- the stream's state is untyped JSON
type Held = { id: number; apply: (data: Json) => Json; savedOver?: Json };

/** What each change makes of the state; undefined for an action whose result only the server knows. */
export function expectedState(path: string, payload: Json): ((data: Json) => Json) | undefined {
  if (path === "alerts") return data => ({ ...data, alerts: payload.level });
  if (path === "afk" && payload.mode) return data => ({ ...data, mode: payload.mode, afkScope: payload.scope, afk: data.afk && { ...data.afk, why: "manual" } });
  if (path === "model") return data => ({ ...data, agents: data.agents.map((agent: Json) =>
    agent.id === payload.target && agent.modelControl ? { ...agent, modelControl: { ...agent.modelControl, current: payload.model } } : agent) });
  if (path === "move-task") return data => data.project !== payload.project || !data.tasks?.tasks ? data
    : { ...data, tasks: { ...data.tasks, tasks: data.tasks.tasks.map((task: Json) => task.id === payload.id ? { ...task, status: payload.status } : task) } };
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
    say("Saving…");
    const result = await sent;
    setHeld(list => result.ok ? list.map(item => item.id === id ? { ...item, savedOver: latest.current } : item) : list.filter(item => item.id !== id));
    return result;
  }, [say]);
  const live = held.filter(item => !item.savedOver || item.savedOver === data);
  if (live.length !== held.length) setHeld(live);
  return { shown: live.reduce<Json>((state, item) => item.apply(state), data) as T, hold };
}
