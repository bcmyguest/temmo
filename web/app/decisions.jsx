"use client";

import { Button } from "@/components/ui/button";
import { ageOf } from "@/lib/task-board";
import { taskLink } from "@/lib/task-tags";
import { selectionHash } from "@/lib/selection";
import { openSessionPick } from "@/lib/session-panel-route";
import { LegacyApprovalCard, LegacyQuestionCard, SuspensionCard } from "./cards";

/**
 * One item of the waiting list (waitingItems in web/lib/attention.js) with its answer controls: the Decision inbox and
 * the Agenda both draw it. TaskQuestionCard and ReviewTask are passed in, because tasks.jsx draws this item too.
 */
export function WaitingItem({ item, now, disabled, action, setMode, seen, markSeen, openTask, TaskQuestionCard, ReviewTask }) {
  const { project } = item;
  const seenKey = JSON.stringify([project, item.key]);
  const session = item.from?.includes("#") ? "#" + selectionHash(openSessionPick({ project, harness: item.from.split("#")[0], session: item.from })) : "";
  const sender = item.agentName || item.from;
  // Skip closes a prompt unanswered; a suspended run, a build and a run request have no prompt to fall back on, and one
  // answered in the terminal or on the agent machine closes there.
  const skippable = (item.kind === "Approval" || item.kind === "Question") && !item.approval?.owned && !item.approval?.terminal && !item.onMachine;
  return <div className="flex min-w-0 flex-col gap-1.5">
    {seen && !seen.has(seenKey) && <button type="button" aria-label="Mark new decision as seen"
      className="w-fit rounded-md border border-primary/60 bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/25"
      onClick={() => markSeen(seenKey)}>New</button>}
    <p className="text-xs text-muted-foreground">
      {session ? <a className="underline" href={session}>{sender}</a> : sender}
      {sender && item.time > 0 && " · "}{item.time > 0 && <>Waiting {ageOf(item.time * 1000, now)}</>}
      {item.run && <> · <a className="underline" href={"#" + selectionHash({ project, level: "patterns", run: item.run })}>Run {item.run}</a></>}
    </p>
    {item.kind === "TaskQuestion" && TaskQuestionCard ? <ul><TaskQuestionCard task={item.taskRow} compose={() => openTask(project, item.task.id)}
      decide={(id, answer) => action("decide", { project, id, answer }, "Decided")} skip={id => action("skip", { project, taskId: id }, "Skipped")}/></ul>
      : item.kind === "Review" ? <ul><ReviewTask task={item.taskRow} review={item.taskRow.review}
        decide={(id, decision, note, packet) => action("review", { project, id, decision, note, ...packet }, decision === "accept" ? "Build accepted" : "Build returned")}/></ul>
      : item.kind === "RunRequest" ? <p className="rounded-xl border border-primary/50 p-3 text-sm">Asks to run a script. <a className="font-medium underline" href={session}>Open the session</a> to read it, then run or decline it.</p>
      : item.kind === "Suspension" ? <SuspensionCard suspension={item.suspension} disabled={disabled}
        resume={() => action("pattern", { project, advanceRun: item.run, advanceConfirmation: item.suspension.id }, "Resumed")}/>
      : item.onMachine ? <p className="rounded-xl border border-primary/50 p-3 text-sm">{item.approval.summary} Answer it on the agent machine.</p>
      : item.kind === "Approval" ? <LegacyApprovalCard approval={item.approval} now={now} disabled={disabled}
        act={payload => action("approve", { project, ...payload }, "Sent")} setMode={setMode && (payload => setMode({ project, ...payload }))}/>
      : <LegacyQuestionCard body={item.body} disabled={disabled}
        onAnswer={body => action("reply", { project, question: item.question, body }, "Reply sent")}/>}
    {skippable && <Button variant="ghost" size="sm" className="w-fit rounded-md text-muted-foreground" disabled={disabled}
      onClick={() => action("skip", { project, id: item.key }, "Skipped")}>Skip</Button>}
  </div>;
}

/** The Decision inbox: everything that waits on the operator in every project, grouped by project and task. */
export function DecisionQueue({ decisions = [], now, ...item }) {
  const groups = new Map();
  for (const decision of [...decisions].sort((a, b) => a.time - b.time)) {
    if (decision.expiresAt && decision.expiresAt < now) continue;
    const key = JSON.stringify([decision.project, decision.task?.id, decision.task ? "" : decision.run || decision.from]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(decision);
  }
  const count = [...groups.values()].reduce((total, items) => total + items.length, 0);
  return <section aria-label="Decision inbox" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-sm font-semibold">Waiting on you · {count}</h2>
    {!count && <p className="text-sm text-muted-foreground">Nothing waits on you.</p>}
    {[...groups].map(([key, items]) => {
      const { project, task } = items[0];
      return <section key={key} className="flex min-w-0 flex-col gap-3 rounded-2xl bg-card shadow-surface p-3 [overflow-wrap:anywhere]">
        <h3 className="text-sm font-medium">
          {project}{task && <> · <a className="underline" href={taskLink(project, task.id)}>{task.title || task.id}</a> · {task.priority}</>}
        </h3>
        {items.map(decision => <WaitingItem key={decision.key} {...item} item={decision} now={now}/>)}
      </section>;
    })}
  </section>;
}
