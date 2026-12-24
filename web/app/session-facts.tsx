"use client";
// The line under a session's name: its project, its model and where it runs; the last two open a sheet with every known fact.
import { useState, type ReactNode } from "react";
import { ChevronRight, CornerLeftUp } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { modelName } from "@/lib/model-name";
import type { Agent, Thread } from "@/lib/thread-groups";
import { short } from "./chat-shared";
import { ThreadPlace } from "./thread-place";

type SessionAgent = Agent & {
  model?: string; modelControl?: { current?: string }; where?: string; parent?: string;
  checkout?: { branch?: string; head?: string; detached?: boolean };
  // Sent for the open session only (web/server/session-details.ts).
  cwd?: string; sandboxName?: string; task?: string;
};
type Props = { agent?: SessionAgent; thread?: Thread; wide: boolean; project: ReactNode; parentName?: string; openThread: () => void; openParent: () => void };

const LINK = "min-w-0 items-center gap-1 rounded-md underline-offset-2 hover:text-foreground hover:underline max-md:hidden";
const GO = "flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md text-left text-sm hover:bg-accent";
// A phone row is 28 px high; its touch area starts at the row's top, so it leaves the agent switcher above alone.
const TAP = "max-md:min-h-7 max-md:pointer-coarse:before:-translate-x-1/2 max-md:pointer-coarse:before:-translate-y-[calc(50%-8px)]";

function Fact({ label, mono, children }: { label: string; mono?: boolean; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-0.5">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className={cn("text-sm", mono ? "break-all font-mono" : "whitespace-pre-wrap wrap-anywhere")}>{children}</dd>
  </div>;
}

export function SessionFacts({ agent, thread, wide, project, parentName, openThread, openParent }: Props) {
  const [open, setOpen] = useState(false);
  const model = agent?.modelControl?.current || agent?.model || "";
  const sandbox = agent?.where === "openshell" || Boolean(agent?.sandboxName);
  const place = sandbox ? "sandbox" : agent?.where ? "this machine" : "";
  const said = [modelName(model), place].filter(Boolean);
  const { branch, head, detached } = agent?.checkout || {};
  const leave = (go: () => void) => { setOpen(false); go(); };
  const title = thread?.title || "Untitled";
  return <div className="flex min-w-0 items-center gap-x-1.5 text-xs text-muted-foreground max-md:flex-wrap md:overflow-hidden">
    {wide ? project : <span className={cn("flex min-w-0 max-w-max flex-1 basis-16 [&>button]:min-h-7 pointer-coarse:[&>button]:before:-translate-x-1/2 pointer-coarse:[&>button]:before:-translate-y-[calc(50%-8px)]")}>{project}</span>}
    {thread && <button type="button" onClick={openThread} aria-label={"Open the thread chat: " + (thread.title || thread.id)} title={"Open the thread chat: " + (thread.title || thread.id)}
      className={cn(LINK, "shrink truncate")}>· {title}</button>}
    {thread && <ThreadPlace place={thread.place} branch={thread.branch} className="shrink max-md:hidden @max-[35rem]:hidden"/>}
    {agent && <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger data-tap data-session-facts aria-label={[said.join(", "), "session details"].filter(Boolean).join(", ")} title="Session details"
        className={cn("flex max-w-full shrink-0 items-center rounded-md underline-offset-2 hover:text-foreground hover:underline", TAP)}>
        <span className="wrap-anywhere md:whitespace-nowrap">{said.join(" · ") || "Details"}</span>
      </SheetTrigger>
      <SheetContent side={wide ? "right" : "bottom"} className="max-h-dvh overflow-y-auto p-0 max-md:max-h-[85dvh]">
        <div className="px-4 pt-4"><SheetTitle>Session details</SheetTitle>
          <SheetDescription>What this agent runs on and what it works on</SheetDescription></div>
        <dl className="flex flex-col gap-3 px-4 last:pb-[max(1rem,env(safe-area-inset-bottom))]">
          {model && <Fact label="Model">{modelName(model)}{modelName(model) !== model && <span className="block break-all font-mono text-xs text-muted-foreground">{model}</span>}</Fact>}
          {place && <Fact label="Runs in">{sandbox ? "OpenShell sandbox" : "This machine"}{agent.sandboxName && <span className="block break-all font-mono text-xs text-muted-foreground">{agent.sandboxName}</span>}</Fact>}
          {agent.cwd && <Fact label="Folder" mono>{agent.cwd}</Fact>}
          {branch ? <Fact label="Branch" mono>{branch}</Fact> : detached && head && <Fact label="Commit, no branch" mono>{head}</Fact>}
          {agent.task && <Fact label="Task">{agent.task}</Fact>}
        </dl>
        {(thread || agent.parent) && <div className="flex flex-col border-t px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2">
          {thread && <button type="button" className={GO} aria-label={"Go to thread: " + title} onClick={() => leave(openThread)}>
            <span className="min-w-0 flex-1 wrap-anywhere">Thread: {title}</span><ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/></button>}
          {agent.parent && <button type="button" className={GO} aria-label={"Go to parent " + agent.parent} onClick={() => leave(openParent)}>
            <span className="min-w-0 flex-1 wrap-anywhere">Parent: {parentName || short(agent.parent)}</span><ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/></button>}
        </div>}
      </SheetContent>
    </Sheet>}
    {agent?.parent && <button type="button" onClick={openParent} title={"Started by " + agent.parent} aria-label={"Back to parent " + agent.parent} className={cn(LINK, "flex")}>
      <CornerLeftUp aria-hidden className="size-3.5 shrink-0"/><span className="truncate">parent {short(agent.parent)}</span></button>}
  </div>;
}
