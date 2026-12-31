"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { sameWork, type WorkTask } from "@/lib/same-work";
import type { Thread } from "@/lib/thread-groups";

type SendOptions = { another?: boolean };
type Props = {
  text: string; threads: Thread[]; tasks?: WorkTask[]; worktree?: string; inThread: boolean;
  setThread: (id: string) => void; submit: (options?: SendOptions) => void; refocus: () => void;
};

/** The open thread a new one would repeat (docs/threads.md "Reuse"), until the operator picks; hold stops a send that comes first. */
export function useSameWork({ text, threads, tasks, worktree, inThread, setThread, submit, refocus }: Props) {
  const [refused, setRefused] = useState<string[]>([]);
  const [send, setSend] = useState<SendOptions | null>(null);
  const held = useRef<SendOptions | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  const found = useMemo(() => inThread ? undefined : sameWork({ text, threads, tasks, worktree }), [text, threads, tasks, worktree, inThread]);
  const match = found && !refused.includes(found.id) ? found : undefined;
  // An edit after a held send is a new draft, which waits for its own send.
  useEffect(() => { held.current = null; }, [text]);
  // The send runs one render after the choice, with the picked thread in place.
  useEffect(() => { if (send) { setSend(null); submit(send); } }, [send]);

  function hold(options: SendOptions): boolean {
    if (!match) return false;
    held.current = options;
    first.current?.focus();
    return true;
  }
  function choose(apply: () => void) {
    apply();
    if (held.current) setSend(held.current); else refocus();
    held.current = null;
  }
  const line = match && <div role="status" data-same-work={match.id} className="flex min-w-0 flex-wrap items-center gap-x-1 px-2 pt-1.5 text-sm">
    <span className="flex min-w-0 max-w-full flex-1 basis-56"><span className="truncate font-medium">{match.title || match.branch || match.id}</span><span className="shrink-0 whitespace-pre"> is already on this</span></span>
    <span className="flex shrink-0 gap-1">
      <Button ref={first} type="button" variant="secondary" size="sm" className="min-h-11 md:min-h-0" onClick={() => choose(() => setThread(match.id))}>Continue there</Button>
      <Button type="button" variant="ghost" size="sm" className="min-h-11 md:min-h-0" onClick={() => choose(() => setRefused(ids => [...ids, match.id]))}>Start new</Button>
    </span>
  </div>;
  return { hold, line };
}
