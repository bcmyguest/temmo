"use client";
// The parts only a chat needs: its messages, its live rows and its composer, on assistant-ui. They load apart from the start.
import { getExternalStoreMessages, ThreadPrimitive } from "@assistant-ui/react";
import type { ComponentProps, RefObject } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { ChatRuntimeProvider } from "@/components/chat/thread";
import { agentDetail } from "@/lib/agent-detail";
import { shortName } from "@/lib/thread-groups";
import { ActivityRow, Working } from "./activity";
import { sentNotice } from "./cards";
import { Composer } from "./chat-composer";
import { ChatMessage, CompletionRow, LiveRow, QueueRow } from "./chat-message";
import { ago, seatOf } from "./chat-shared";
import { showFound } from "./found-messages";
import { JumpContext, useOlderMessages } from "./older-messages";

export { LiveRow, QueueRow, Working };

// The composer's runtime only sends; the thread list has its own runtime.
const NO_ENTRIES: never[] = [];

// The bus's own shapes: lib/chat-turns.js builds the entries, web/server/ui.ts the agents.
type Any = ReturnType<typeof JSON.parse>;
type MessagesProps = {
  entries: Any[]; agents: Any[]; operator: string; me?: string; now: number; finding: string; session: string; disabled: boolean; taskLinks: unknown;
  stick: RefObject<StickToBottomContext | null>; open: (address: string) => void; goRun: (row: Any) => void; replyFrom: (target: Any) => void;
  action: (path: string, payload: Any, done: string) => Promise<boolean | string>; setMode: (change: Any) => Promise<boolean>;
};

/** A chat's messages and activity rows, the newest first on screen and the older ones after. */
export function Messages({ entries, agents, operator, me, now, finding, session, disabled, taskLinks, stick, open, goRun, replyFrom, action, setMode }: MessagesProps) {
  const { shown, jump } = useOlderMessages(entries, stick, Boolean(finding));
  const when = (at: number) => ago(at, now);
  return <JumpContext.Provider value={jump}><ChatRuntimeProvider entries={shown} operator={operator} onSend={undefined}>
    <ThreadPrimitive.Messages>
      {({ message }) => {
        const [entry] = getExternalStoreMessages<Any>(message) || [];
        if (!entry) return null;
        if (entry.activity) return entry.activity.type === "completion"
          ? <CompletionRow row={{ ...entry.activity, seat: seatOf(agents, entry.activity.agent) }} when={when} open={open}/>
          : <ActivityRow row={entry.activity} when={when} now={now} goRun={goRun} openSession={open} continued={entry.continued}/>;
        const sender = agents.find(agent => agent.id === entry.message.from);
        return <ChatMessage message={entry.message} operator={operator} me={me} now={now} open={open} disabled={disabled} taskLinks={taskLinks}
          here={session} continued={entry.continued} detail={session ? "" : agentDetail(sender)} name={entry.message.from === session ? "" : shortName(sender)}
          act={(payload: Any) => action("approve", payload, sentNotice(payload))} answer={(id: string, body: string) => action("reply", { question: id, body }, "Answer sent")}
          skip={(payload: Any) => action("skip", payload, "Skipped")} setMode={setMode}
          found={entry.message.id === finding ? showFound : undefined} stick={stick} replyFrom={finding ? undefined : replyFrom}/>;
      }}
    </ThreadPrimitive.Messages>
  </ChatRuntimeProvider></JumpContext.Provider>;
}

/** The composer in a runtime of its own; onSend posts what it holds. */
export function ChatComposer({ operator, bridge, ...props }: { operator: string; bridge: RefObject<((body: string) => Promise<boolean | string>) | null> } & Omit<ComponentProps<typeof Composer>, "sendBridgeRef">) {
  return <ChatRuntimeProvider entries={NO_ENTRIES} operator={operator} onSend={(body: string) => bridge.current?.(body)}>
    <Composer sendBridgeRef={bridge} {...props}/>
  </ChatRuntimeProvider>;
}
