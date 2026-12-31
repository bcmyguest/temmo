"use client";

import { Button } from "@/components/ui/button";
import { ageOf } from "@/lib/task-board";
import { taskLink } from "@/lib/task-tags";
import { selectionHash } from "@/lib/selection";
import { openSessionPick } from "@/lib/session-panel-route";
import { LegacyApprovalCard, LegacyQuestionCard, SuspensionCard, sentNotice } from "./cards";

/**
 * One item of the waiting list (waitingItems in web/lib/attention.js) with its answer controls: the Decisions page and
 * the Agenda both draw it. TaskQuestionCard and ReviewTask are passed in, because tasks.jsx draws this item too.
 */
export function WaitingItem({ item, now, disabled, action, setMode, seen, markSeen, openTask, answerOf, TaskQuestionCard, ReviewTask, heading }) {
  const { project } = item;
  const seenKey = JSON.stringify([project, item.key]), fresh = seen && !seen.has(seenKey);
  const session = item.from?.includes("#") ? "#" + selectionHash(openSessionPick({ project, harness: item.from.split("#")[0], session: item.from })) : "";
  const sender = item.agentName || item.from;
  // Skip closes a prompt unanswered; a suspended run, a build and a run request have no prompt to fall back on, and one
  // answered on the agent machine closes there.
  const skippable = (item.kind === "Approval" || item.kind === "Question") && !item.approval?.owned && !item.onMachine;
  const sent = answerOf?.(item);
  const age = item.time > 0 ? ageOf(item.time * 1000, now) : "";
  const asked = <p className="text-xs text-muted-foreground">
    {sender && <>asked by {session ? <a data-tap className="font-mono underline" href={session}>{sender}</a> : <span className="font-mono">{sender}</span>}</>}
    {sender && age && " · "}{age && age + " ago"}
    {item.run && <> · <a data-tap className="underline" href={"#" + selectionHash({ project, level: "patterns", run: item.run })}>Run {item.run}</a></>}
  </p>;
  const note = "flex flex-col gap-2 rounded-2xl border border-primary bg-card p-3 text-sm shadow-surface";
  const skip = skippable && <Button variant="ghost" size="sm" className="h-9 w-fit rounded-md text-muted-foreground max-md:h-11" disabled={disabled} {...sent?.button("skip")}
    onClick={() => action("skip", { project, id: item.key }, "Skipped")}>{sent?.word("skip") ?? "Skip"}</Button>;
  return <div className="flex min-w-0 flex-col gap-2">
    {(heading || fresh) && <div className="flex min-w-0 items-start gap-3">{heading}
      {fresh && <button type="button" aria-label="Mark new decision as seen"
        data-tap className="ml-auto shrink-0 rounded-md border border-primary/60 bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/25"
        onClick={() => markSeen(seenKey)}>New</button>}</div>}
    {item.kind === "TaskQuestion" && TaskQuestionCard ? <ul><TaskQuestionCard task={item.taskRow} asked={asked} sent={sent} compose={() => openTask(project, item.task.id)}
      decide={(id, answer) => action("decide", { project, id, answer, asked: item.taskRow.question?.at }, "Answer sent")} skip={id => action("skip", { project, taskId: id, asked: item.taskRow.question?.at }, "Skipped")}/></ul>
      : item.kind === "Review" ? <ul><ReviewTask task={item.taskRow} review={item.taskRow.review} age={age} sent={sent}
        decide={(id, decision, note, packet) => action("review", { project, id, decision, note, ...packet }, decision === "accept" ? "Build accepted" : "Build returned")}/></ul>
      : item.kind === "RunRequest" ? <div className={note}><p>Asks to run a script. <a data-tap className="font-medium underline" href={session}>Open the session</a> to read it, then run or deny it.</p>{asked}</div>
      : item.kind === "Login" ? <div className={note}><p>{item.body}. <a data-tap className="font-medium underline" href={session}>Open the session</a> for the command, then try again.</p></div>
      : item.kind === "Suspension" ? <SuspensionCard suspension={item.suspension} asked={asked} disabled={disabled}
        resume={() => action("pattern", { project, advanceRun: item.run, advanceConfirmation: item.suspension.id }, "Resumed")}/>
      : item.onMachine ? <div className={note}><p>{item.approval.summary} Answer it on the agent machine.</p>{asked}</div>
      : item.kind === "Approval" ? <LegacyApprovalCard approval={item.approval} asked={asked} now={now} disabled={disabled} skip={skip}
        act={payload => action("approve", { project, ...payload }, sentNotice(payload))} setMode={setMode && (payload => setMode({ project, ...payload }))}/>
      : <LegacyQuestionCard question={item.question} body={item.body} asked={asked} disabled={disabled} skip={skip}
        onAnswer={body => action("reply", { project, question: item.question, body }, "Answer sent")}/>}
  </div>;
}

/** The Decisions page: everything that waits on the operator in every project, grouped by project and task. An answered item shows its result until the server drops it, and is not counted. */
export function DecisionQueue({ decisions = [], now, ...item }) {
  const groups = new Map();
  for (const decision of [...decisions].sort((a, b) => a.time - b.time)) {
    if (decision.expiresAt && decision.expiresAt < now) continue;
    const key = JSON.stringify([decision.project, decision.task?.id, decision.task ? "" : decision.run || decision.from]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(decision);
  }
  const count = [...groups.values()].flat().filter(decision => !item.answerOf?.(decision)?.done).length;
  return <section aria-label="Decisions" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-lg font-bold">Waiting on you · {count}</h2>
    {!groups.size && <p className="text-sm text-muted-foreground">Nothing waits on you.</p>}
    {[...groups].map(([key, items]) => {
      const { project, task } = items[0];
      const heading = <h3 className="min-w-0 text-base font-semibold">
        {project}{task && <> · <a data-tap className="underline underline-offset-4" href={taskLink(project, task.id)}>{task.title || task.id}</a> · {task.priority}</>}
      </h3>;
      return <section key={key} className="flex min-w-0 flex-col gap-3 border-t pt-3 [overflow-wrap:anywhere]">
        {items.map((decision, i) => <WaitingItem key={decision.key} {...item} item={decision} now={now} heading={i === 0 && heading}/>)}
      </section>;
    })}
  </section>;
}
