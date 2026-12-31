"use client";
import { useContext, useState } from "react";
import { Check, CheckCheck, CircleHelp, GitPullRequest, ShieldQuestion, SkipForward, SquareTerminal, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MessageContent } from "@/components/ui/message";
import { Textarea } from "@/components/ui/textarea";
import { ChoiceList, ChoiceSummary } from "@/components/ui/choice-list";
import { Input } from "@ui-sdk/react/input";
import { cn } from "@/lib/utils";
import { ALWAYS_LABEL, allowLabel, BLOCKING_LABEL, cardNote, IN_TERMINAL, SKIPPED, approvalOutcome, offersSessionGrant, isBlocking, approvalSurfaceId, questionText, questionSurfaceId, summaryDetail, terminalHint, toolName } from "@/lib/a2ui";
import { prOutcome, prSurfaceId } from "@/lib/a2ui-pr";
import { CARD, Surface, SurfaceContext } from "@/components/a2ui/surface";
import { ModeMenu } from "./mode-menu";
import { ConfirmButton } from "./pattern-graph";

export { approvalOutcome };

/** The notice after an answer to an approval, when the server names none. */
export const sentNotice = ({ decision }) => decision === "deny" ? "Deny sent" : decision ? "Allow sent" : "Answer sent";

/** AskUserQuestion questions: options as buttons (checkboxes when multiSelect), an Other field, one Answer button; read-only without onSubmit. asked says who asked and when. */
export function ChoiceCard({ questions, answers, onSubmit, disabled, title, skip, asked, sent }) {
  const [picked, setPicked] = useState(() => questions.map(() => []));
  const [other, setOther] = useState(() => questions.map(() => ""));
  const readOnly = !onSubmit || Boolean(answers);
  const value = i => [...picked[i], ...(other[i].trim() ? [other[i].trim()] : [])].join(", ");
  const complete = questions.every((_, i) => value(i));
  function pick(i, next, multi) {
    setPicked(list => list.map((items, j) => j === i ? next : items));
    if (!multi) setOther(list => list.map((text, j) => j === i ? "" : text));
  }
  return <div className={cn(CARD, "flex flex-col gap-3")} data-card="choice">
    {title && <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><CircleHelp className="size-3.5"/>{title}</p>}
    {questions.map((q, i) => {
      const chosen = String(answers?.[q.question] ?? "");
      const labels = chosen ? chosen.split(", ") : [];
      const typed = labels.some(label => !q.options.some(o => o.label === label));
      return <section key={q.question} className={cn("flex min-w-0 flex-col gap-2", i > 0 && "border-t pt-3")}>
        {(q.header || questions.length > 1) && <div className="flex min-w-0 items-center justify-between gap-2">
          {q.header && <Badge variant="secondary" className="min-h-5 max-w-full px-2 text-xs wrap-anywhere whitespace-normal">{q.header}</Badge>}
          {questions.length > 1 && <span className="text-xs text-muted-foreground">{i + 1} of {questions.length}</span>}
        </div>}
        {readOnly ? <>
          <ChoiceSummary question={q.question} chosen={labels.filter(label => q.options.some(o => o.label === label))}/>
          {typed && <p className="text-sm">Answer: <span className="font-medium">{chosen}</span></p>}
          {!answers && <ul className="flex list-disc flex-col gap-0.5 pl-5 text-sm text-muted-foreground">
            {q.options.map(o => <li key={o.label} className="wrap-anywhere"><span className="text-foreground">{o.label}</span>{o.description && " · " + o.description}</li>)}
          </ul>}
        </> : <ChoiceList question={q.question} options={q.options} multiSelect={q.multiSelect === true} value={picked[i]} disabled={disabled || sent?.locked}
          onValueChange={next => pick(i, next, q.multiSelect === true)}>
          <label className="flex min-w-0 flex-col gap-1 pt-0.5">
            <span className="text-xs text-muted-foreground">Or write your own answer</span>
            <Input aria-label={"Other answer: " + q.question} placeholder="Other answer" value={other[i]} disabled={disabled} readOnly={sent?.locked}
              onValueChange={text => { setOther(list => list.map((v, j) => j === i ? text : v)); if (!q.multiSelect && text) setPicked(list => list.map((v, j) => j === i ? [] : v)); }}
              className="h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base text-foreground placeholder:text-muted-foreground sm:h-9 sm:text-sm"/>
          </label>
        </ChoiceList>}
      </section>;
    })}
    {asked}
    {sent?.done ? sent.result : (!readOnly || skip) && <div className="flex items-center justify-end gap-2">
      {skip}
      {!readOnly && <Button className="h-11 rounded-md px-4 sm:h-8 sm:px-3.5" disabled={disabled || !complete} {...sent?.button("submit")}
        onClick={() => onSubmit(Object.fromEntries(questions.map((q, i) => [q.question, value(i)])))}>{sent?.word("submit") ?? "Answer"}</Button>}
    </div>}
    {sent?.problem}
  </div>;
}

/** Dismisses an open decision without answering it; a waiting hook then leaves the harness's own prompt in charge. */
export function SkipButton({ disabled, onSkip, sent }) {
  return <Button size="sm" variant="ghost" className={cn("self-start rounded-md text-muted-foreground", sent?.done && "invisible")} disabled={disabled} {...sent?.button("skip")} onClick={onSkip}><SkipForward/>{sent?.word("skip") ?? "Skip"}</Button>;
}

/** A permission request or choice an agent waits on: the A2UI surface when the stream sent one, else the card below; Skip while open. */
export function ApprovalCard({ skip, ...props }) {
  const open = !approvalOutcome(props.approval, props.now);
  // The A2UI surface draws its own Allow / Deny, so the mode menu sits in the row under it; the legacy card holds it inline.
  const { surfaces, submit, answerOf } = useContext(SurfaceContext);
  const sent = answerOf?.(props.approval.id);
  const surfaced = Boolean(surfaces[approvalSurfaceId(props.approval.id)] && submit);
  const modeMenu = surfaced && open && <CardModeMenu {...props} sent={sent}/>;
  // A runner session has no terminal prompt to fall back on.
  const skippable = skip && open && !props.approval.owned;
  // A choice reads as a question; the chat message header above it already names the agent.
  const count = props.approval.questions?.length ?? 0;
  const kind = count > 1 ? count + " questions" : count ? "Question" : "Approval";
  return <>
    <Surface id={approvalSurfaceId(props.approval.id)} head={count ? undefined : props.head} kind={kind} open={open} fallback={<LegacyApprovalCard {...props}/>}/>
    {modeMenu && <div className={cn("flex justify-end", sent?.done && "invisible")}>{modeMenu}</div>}
    {skippable && <SkipButton disabled={props.disabled} sent={sent} onSkip={() => skip({ id: props.approval.id })}/>}
  </>;
}

/** The mode menu for an open runner-owned permission request, or null; setMode posts /mode to the session. */
function CardModeMenu({ approval, disabled, act, setMode, sent }) {
  const control = approval.modeControl;
  if (!setMode || !control || approval.questions || approval.terminal) return null;
  return <ModeMenu harness={approval.harness} control={control} disabled={disabled || sent?.locked}
    setMode={mode => setMode({ target: control.address, mode })} allow={() => act({ id: approval.id, decision: "allow" })}/>;
}

/** A permission request or choice an agent waits on: Allow / Deny (or the choice card) until it closes, then the outcome; a list that draws this card passes its Skip button and the line saying who asked and when. */
export function LegacyApprovalCard({ approval, now, disabled, act, setMode, skip, asked }) {
  const outcome = approvalOutcome(approval, now);
  const open = !outcome;
  const answered = useContext(SurfaceContext).answerOf?.(approval.id);
  const sent = open ? answered : undefined;
  // No answer buttons: the hook published this card while AFK was off, so the terminal prompt answers it.
  // The hint follows the live mode, so the card never claims AFK is off after the operator turned it back on.
  const terminal = approval.terminal === true;
  if (approval.questions) {
    return <div className="flex w-full flex-col gap-1.5" data-terminal={terminal || undefined}>
      <ChoiceCard questions={approval.questions} answers={approval.answers} disabled={disabled || !open || terminal}
        title={"Question" + (!open ? " · closed" : terminal ? " · " + IN_TERMINAL : "")} asked={asked}
        onSubmit={open && !terminal ? answers => act({ id: approval.id, answers }) : undefined} skip={skip} sent={sent}/>
      {outcome && <p className="text-xs text-muted-foreground" data-outcome={approval.state}>{outcome}{approval.by && " · " + approval.by}</p>}
    </div>;
  }
  return <div className={cn(CARD, "flex flex-col gap-2", open && !sent?.done && "border-2 border-primary")} data-card="approval" data-terminal={terminal || undefined}>
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ShieldQuestion className="size-3.5"/>Permission · {toolName(approval.tool)}</p>
    {summaryDetail(approval) && <pre className="max-h-40 overflow-auto rounded-lg border bg-muted/50 px-2 py-1.5 font-mono text-xs whitespace-pre-wrap">{summaryDetail(approval)}</pre>}
    {asked}
    {open && !terminal && cardNote(approval) && <p className="text-xs text-muted-foreground">{cardNote(approval)}</p>}
    {open && terminal ? <p className="flex items-center gap-1.5 text-xs font-medium text-primary"><SquareTerminal className="size-3.5 shrink-0"/>{IN_TERMINAL}<span className="font-normal text-muted-foreground">· {terminalHint(approval.mode)}</span></p>
      : sent?.done ? sent.result : open ? <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" className="rounded-md max-md:h-11" disabled={disabled} {...sent?.button("allow")} onClick={() => act({ id: approval.id, decision: "allow" })}><Check/>{sent?.word("allow") ?? allowLabel(approval)}</Button>
      {offersSessionGrant(approval) && <Button size="sm" variant="outline" className="rounded-md max-md:h-11" disabled={disabled} {...sent?.button("always")} onClick={() => act({ id: approval.id, decision: "always" })}><CheckCheck/>{sent?.word("always") ?? ALWAYS_LABEL}</Button>}
      <Button size="sm" variant="outline" className="rounded-md max-md:h-11" disabled={disabled} {...sent?.button("deny")} onClick={() => act({ id: approval.id, decision: "deny" })}><X/>{sent?.word("deny") ?? "Deny"}</Button>
      {skip}
      <span className="ms-auto"><CardModeMenu approval={approval} disabled={disabled} act={act} setMode={setMode} sent={sent}/></span>
    </div> : <p className="text-xs text-muted-foreground" data-outcome={approval.state}>{outcome}{approval.by && " · " + approval.by}</p>}
    {(terminal || !open) && !sent?.done && skip}
    {sent?.problem}
  </div>;
}

/** An ask_question post: the A2UI surface when the stream sent one, else the card below; Skip while open. */
export function QuestionCard({ skip, ...props }) {
  const open = !props.answer && !props.skipped;
  const sent = useContext(SurfaceContext).answerOf?.(props.question);
  return <>
    <Surface id={questionSurfaceId(props.question)} head={props.head} kind="Question" open={open} fallback={<LegacyQuestionCard {...props}/>}/>
    {skip && open && <SkipButton disabled={props.disabled} sent={sent} onSkip={() => skip({ id: props.question })}/>}
  </>;
}

/** A create-PR request from an agent (lib/pr-card.ts): the A2UI surface when the stream sent one, else the card below. */
export function PrCard({ createPr }) {
  return <Surface id={prSurfaceId(createPr.id)} kind="Create PR" open={!prOutcome(createPr)} fallback={<LegacyPrCard createPr={createPr}/>}/>;
}

/** The fallback when no surface arrived: the note, then Create PR and Dismiss while open, or the outcome once closed. */
function LegacyPrCard({ createPr }) {
  const { submit, disabled, answerOf } = useContext(SurfaceContext);
  const outcome = prOutcome(createPr);
  const sent = outcome ? undefined : answerOf?.(createPr.id);
  const send = name => submit?.({ forwardedProps: { a2uiAction: { userAction: { surfaceId: prSurfaceId(createPr.id), name, context: { id: createPr.id } } } } });
  return <div className={cn(CARD, "flex flex-col gap-2", !outcome && "border-2 border-primary")} data-card="pr">
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><GitPullRequest className="size-3.5"/>Create PR · {createPr.harness}</p>
    {createPr.note && <pre className="max-h-40 overflow-auto rounded-lg border bg-muted/50 px-2 py-1.5 font-mono text-xs whitespace-pre-wrap">{createPr.note}</pre>}
    {outcome ? <p className="text-xs text-muted-foreground wrap-anywhere" data-outcome={createPr.state}>{outcome}</p>
      : sent?.done ? sent.result : <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="rounded-md" disabled={disabled || !submit} {...sent?.button("dismiss")} onClick={() => send("dismiss")}>{sent?.word("dismiss") ?? "Dismiss"}</Button>
        <Button size="sm" className="rounded-md" disabled={disabled || !submit} {...sent?.button("create")} onClick={() => send("create-pr")}><GitPullRequest/>{sent?.word("create") ?? "Create PR"}</Button>
      </div>}
    {sent?.problem}
  </div>;
}

/** An ask_question post: the question, then its answer, Skipped, or an answer field; a list that draws this card passes its Skip button and the line saying who asked and when. */
export function LegacyQuestionCard({ question, body, answer, by, skipped, disabled, onAnswer, taskLinks, skip, asked }) {
  const [draft, setDraft] = useState("");
  const answered = useContext(SurfaceContext).answerOf?.(question);
  const sent = answer || skipped ? undefined : answered;
  return <div className={cn(CARD, "flex flex-col gap-2", !answer && !skipped && !sent?.done && "border-2 border-primary")} data-card="question">
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><CircleHelp className="size-3.5"/>Question</p>
    {!answer && !skipped && isBlocking(body) && <Badge variant="secondary" className="h-5 border-primary/40 bg-primary/10 px-2 text-xs font-medium text-primary">{BLOCKING_LABEL}</Badge>}
    <MessageContent markdown taskLinks={taskLinks} className="bubble max-w-full bg-transparent p-0 text-base leading-relaxed">{typeof body === "string" ? questionText(body) : body}</MessageContent>
    {asked}
    {answer ? <p className="text-xs text-muted-foreground">Answered: <span className="font-medium text-foreground">{answer}</span>{by && " · " + by}</p>
      : skipped ? <p className="text-xs text-muted-foreground" data-outcome="skipped">{SKIPPED}</p>
      : sent?.done ? sent.result : <div className="flex items-end gap-2">
        {/* One line like a task question's field; a long answer grows it. */}
        <Textarea aria-label="Answer" placeholder="Your answer" rows={1} value={draft} disabled={disabled} readOnly={sent?.locked} onChange={event => setDraft(event.target.value)}
          className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-background px-3 py-1.5 text-sm max-md:min-h-11 max-md:py-2.5"/>
        <Button size="sm" className="h-9 max-md:h-11" disabled={disabled || !draft.trim()} {...sent?.button("submit")} onClick={async () => { if (await onAnswer(draft.trim())) setDraft(""); }}>{sent?.word("submit") ?? "Answer"}</Button>
        {skip}
      </div>}
    {sent?.problem}
  </div>;
}

/** AskUserQuestion questions from a tool call's JSON input, or null. */
export function askedQuestions(tool, input) {
  if (tool !== "AskUserQuestion" || !input) return null;
  try {
    const questions = JSON.parse(input).questions;
    return Array.isArray(questions) && questions.every(q => typeof q?.question === "string" && Array.isArray(q.options) && q.options.every(o => typeof o?.label === "string")) ? questions : null;
  } catch {
    return null;
  }
}

export function SuspensionCard({ suspension, disabled, resume, asked }) {
  const sent = useContext(SurfaceContext).answerOf?.(suspension.id);
  return <div className="flex min-w-0 flex-col items-start gap-2 rounded-2xl border bg-card p-3">
    <p role="alert" className="text-xs">{suspension.reason}. Waiting for operator confirmation.</p>
    {asked}
    {sent?.done ? sent.result : <ConfirmButton label={sent?.word("resume") ?? "Resume handoff"} confirmLabel="Resume"
      question={`Allow ${suspension.from} → ${suspension.to} on "${suspension.on}" to exceed the limit?`}
      disabled={disabled || sent?.locked} onConfirm={resume}/>}
    {sent?.problem}
  </div>;
}
