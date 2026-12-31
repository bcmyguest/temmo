"use client";
import { OutcomeCards } from "./outcomes";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ageOf, agendaGroup, boardClock, columnsOf, countsOf, COLUMNS, FILTERS, plural, statusLabel, stoppedNote } from "@/lib/task-board";
import { priorityOf, sortTasks } from "../../lib/task-order.mjs";
import { cn } from "@/lib/utils";
import { views } from "@/lib/view-memory";
import { TaskGraph } from "./task-graph";

const DOT = { open: "bg-muted-foreground", decided: "bg-foreground", building: "bg-live", review: "bg-primary", blocked: "bg-destructive", done: "bg-muted-foreground/40" };
const PRIORITY_BADGE = {
  P0: "border-destructive/40 bg-destructive/10 text-destructive",
  P1: "border-foreground/40 bg-transparent text-foreground",
  P2: "border-border bg-muted text-muted-foreground",
  P3: "border-border bg-transparent text-muted-foreground",
};
const VIEWS = [["agenda", "Agenda"], ["board", "Board"], ["graph", "Graph"], ["shipped", "Shipped"]];
const CARD = "flex w-full min-w-0 flex-col gap-1.5 rounded-2xl bg-card shadow-surface p-3 text-left text-sm";
// The Agenda's groups below Waiting on you: id, name, dot, rows shown before Show more, starts collapsed.
const AGENDA = [
  ["progress", "Working now", "bg-live", 8],
  ["stopped", "Stopped", "bg-muted-foreground/40", 8],
  ["blocked", "Blocked", "bg-destructive", 5],
  ["backlog", "Backlog", "bg-muted-foreground", 10, true],
  ["done", "Done", "bg-muted-foreground/40", 10, true],
];
// Each owner address to its sessionState; the console supplies them, none by default.
const EMPTY_STATES = {};
// Draws the state dot of a session address; the console supplies it.
const OwnerDots = createContext(() => null);
// A card that waits on the operator, and its controls: a 44 px row on the phone.
const WAITING_CARD = "flex min-w-0 flex-col gap-2 rounded-2xl border bg-card p-3 text-sm shadow-surface";
const FIELD = "h-9 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11";
const CONTROL = "h-9 max-md:h-11";
const WAITING_SHOWN = 5;
const SHOW_MORE = 20;
const LAZY = "[content-visibility:auto] [contain-intrinsic-size:auto_7rem]";

/**
 * A review card's one-line packet: the submitted commit, how much it changed, and whether the branch has moved.
 * The detail view (ReviewTask) is where the verdict is given.
 */
function ReviewLine({ review }) {
  const decision = review.decision;
  const changed = [review.insertions ? `+${review.insertions}` : "", review.deletions ? `−${review.deletions}` : ""].filter(Boolean).join(" ");
  return <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
    <span className="font-mono">{String(review.commit).slice(0, 7)}</span>
    {changed && <span className="font-mono">{changed}</span>}
    <span>{plural(review.files?.length ?? 0, "file")}{review.more > 0 && ` +${review.more}`}</span>
    {review.check?.code !== 0 && <span className="text-destructive">check failed</span>}
    {decision ? <span>{decision.action === "accept" ? "accepted" : "returned"}</span>
      : review.stale ? <span>branch moved</span>
        : <span className="text-primary">waiting for you</span>}
  </p>;
}

// The submitted build's diff, read once mounted. The diff view loads with it, so one failure path covers both.
function ReviewDiff({ href }) {
  const [state, setState] = useState({ loading: true });
  const { View, files, error, loading } = state;
  const load = useCallback(async () => {
    setState({ loading: true });
    try {
      const [view, response] = await Promise.all([import("./diff-review"), fetch(href, { cache: "no-store" })]);
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "The build diff is unavailable");
      setState({ View: view.DiffReview, files: view.parseDiff(await response.text()) });
    } catch (err) {
      setState({ error: err.message });
    }
  }, [href]);
  useEffect(() => { load(); }, [load]);
  return <>
    {loading && <p role="status" className="text-xs text-muted-foreground">Loading the diff…</p>}
    {error && <div className="flex flex-col items-start gap-2 text-xs">
      <p role="alert" className="text-destructive break-words">{error}</p>
      <Button type="button" size="sm" variant="outline" className="max-md:min-h-11" onClick={load}>Try again</Button>
    </div>}
    {files && (files.length ? <View files={files}/> : <p className="text-xs text-muted-foreground">This build changed no files.</p>)}
  </>;
}

/**
 * The verdict on a completed build, as one card: what it was asked to do, the packet line, the host check, then one row
 * with Accept, Return and the diff. Return opens a one-line note so the next build knows what to change. It needs only the
 * task, its packet and `decide(id, decision, note, packet)`, so any list can hold it; age is how long it has waited.
 */
export function ReviewTask({ task, review, decide, age, sent }) {
  const [note, setNote] = useState("");
  const [returning, setReturning] = useState(false);
  // null until the diff is first opened, so it loads on demand and stays loaded once closed.
  const [diff, setDiff] = useState(null);
  const returnButton = useRef(null);
  const decided = review.decision;
  const open = !decided && !review.stale;
  const builder = task.owner || task.builderUnit;
  const send = async (decision, text) => {
    if (await decide(task.id, decision, text, { commit: review.commit, submission: review.submission })) setNote("");
  };
  return <li className={cn(WAITING_CARD, open && "border-primary/50")}>
    <TaskMetadata task={task} fullId/>
    <p className="font-medium leading-snug wrap-break-word">{task.title}</p>
    {review.criteria && <p className="text-xs text-muted-foreground break-words">Asked for: {review.criteria}</p>}
    <ReviewLine review={review}/>
    <p className="text-xs text-muted-foreground">
      on <span className="font-mono">{review.branch}</span>
      {builder && <> · built by <span className="font-mono">{builder}</span></>}
      {age && <> · {age} ago</>}
    </p>
    {review.check?.text && <p className="rounded border bg-background/60 p-2 font-mono text-xs break-words">{review.check.text}</p>}
    {decided ? <p className="text-xs">
      <span className="text-muted-foreground">{decided.action === "accept" ? "Accepted" : "Returned"} by </span>
      <span className="font-mono">{decided.by}</span>
      {decided.note && <span className="text-muted-foreground"> ({decided.note})</span>}
    </p> : review.stale && <p className="text-xs text-muted-foreground">
      The branch moved past this commit, so this packet can no longer be decided. Queue the task for a fresh build.
    </p>}
    <div className="flex flex-wrap items-center gap-2">
      {open && sent?.done ? sent.result : open && <>
        <Button type="button" size="sm" className={CONTROL} {...sent?.button("accept")} onClick={() => send("accept")}>{sent?.word("accept") ?? "Accept build"}</Button>
        <Button ref={returnButton} type="button" size="sm" variant="outline" className={CONTROL} aria-expanded={returning} {...sent?.button()}
          onClick={() => !sent?.locked && setReturning(!returning)}>Return</Button>
      </>}
      <Button type="button" size="sm" variant="ghost" className={cn(CONTROL, "text-muted-foreground")} aria-expanded={diff === true}
        onClick={() => setDiff(!diff)}>View the diff</Button>
    </div>
    {open && returning && !sent?.done && <form className="flex gap-2" onSubmit={event => { event.preventDefault(); send("return", note); }}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setReturning(false); returnButton.current?.focus(); } }}>
      <input autoFocus value={note} onChange={event => setNote(event.target.value)} maxLength={500} aria-label={`Return note for ${task.title}`}
        placeholder="What should change?" enterKeyHint="send" readOnly={sent?.locked} className={FIELD}/>
      <Button type="submit" size="sm" variant="outline" className={CONTROL} disabled={!note.trim()} {...sent?.button("return")}>{sent?.word("return") ?? "Send"}</Button>
    </form>}
    {open && sent?.problem}
    {diff !== null && <div hidden={!diff} className="min-w-0"><ReviewDiff key={review.diff} href={review.diff}/></div>}
  </li>;
}


function TaskMetadata({ task, fullId, showId = true }) {
  const priority = priorityOf(task);
  return <div className="flex w-full min-w-0 items-start gap-2">
    <Badge variant="outline" aria-label={`priority ${priority}`} className={cn("shrink-0 font-mono text-xs", PRIORITY_BADGE[priority])}>{priority}</Badge>
    {showId && <span className={cn("min-w-0 font-mono text-xs text-muted-foreground", fullId ? "wrap-anywhere" : "truncate")}>{task.id}</span>}
  </div>;
}

function OwnerDot({ owner }) {
  return useContext(OwnerDots)(owner);
}

// A last note longer than this many characters is folded on its card.
const NOTE_FOLD = 500;

const Card = memo(function Card({ task, age, compose, open, fullId, continuation, recover }) {
  const [wholeNote, setWholeNote] = useState(false);
  const longNote = task.last?.text.length > NOTE_FOLD;
  const noteLine = useRef(null);
  const [overflows, setOverflows] = useState(false);
  // On a wide screen the folded lines can hold the whole note, which then needs no button.
  useEffect(() => {
    const line = noteLine.current;
    if (!longNote || wholeNote || !line) return;
    const watch = new ResizeObserver(() => setOverflows(line.scrollHeight > line.clientHeight));
    watch.observe(line);
    return () => watch.disconnect();
  }, [longNote, wholeNote, task.last?.text]);
  const body = <>
    <TaskMetadata task={task} fullId={fullId}/>
    <span className="w-full font-medium leading-snug wrap-break-word">{task.title}</span>
    {task.detail && <p className="text-xs text-muted-foreground break-words">{task.detail}</p>}
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {task.owner ? <span className="flex min-w-0 items-center gap-1.5 font-mono">
        <OwnerDot owner={task.owner}/>
        <span className="truncate">{task.owner}</span>
      </span> : <span>{task.builderUnit || "No owner"}</span>}
      {task.ownerRunningJobs > 0 && <span>{task.ownerRunningJobs} running {task.ownerRunningJobs === 1 ? "job" : "jobs"}</span>}
      {task.run && <Badge variant="outline" className="font-mono">run {task.run}</Badge>}
      {task.blockers?.length > 0 && <span>waits on {task.blockers.join(", ")}</span>}
    </div>
    {task.question?.answer && <p className="break-words text-xs"><span className="text-muted-foreground">{task.question.text} → </span><span className="font-medium">{task.question.answer.text}</span></p>}
    {task.last && <p className="flex min-w-0 gap-2 border-l-2 pl-2 text-xs">
      <span ref={noteLine} className={cn("min-w-0 flex-1 wrap-anywhere", longNote && (wholeNote ? "whitespace-pre-line" : "line-clamp-6"))}>{task.last.text}</span>
      <span className="shrink-0 text-muted-foreground">{age} ago</span>
    </p>}
  </>;
  return <li className={LAZY}>
    <button type="button" aria-label={`Message about ${task.title}`} onClick={() => compose(task.id)} className={cn(CARD, "transition-colors hover:bg-accent")}>{body}</button>
    {longNote && (wholeNote || overflows) && <Button type="button" size="sm" variant="ghost" className={cn(CONTROL, "m-1")} aria-expanded={wholeNote} aria-label={`${wholeNote ? "Show less of" : "Show"} the whole note on ${task.title}`}
      onClick={() => setWholeNote(!wholeNote)}>{wholeNote ? "Show less" : "Show the whole note"}</Button>}
    {task.recovery && recover && <BuilderRecovery task={task} recover={recover}/>}
    {task.owner && !task.recovery && <Button type="button" size="sm" variant="ghost" onClick={() => open(task.owner)}>Open owner session</Button>}
    {task.previousHarness && continuation && !task.recovery && <ContinueBuilder task={task} {...continuation}/>}
  </li>;
});

function CompactCard({ task, age, inspect, move, dragStart }) {
  return <li className="min-w-0 rounded-xl bg-card shadow-surface p-2">
    <button type="button" className="flex w-full min-w-0 flex-col gap-1 text-left hover:underline" onClick={() => inspect(task.id)}>
      <TaskMetadata task={task}/>
      <span className="line-clamp-2 text-sm font-medium wrap-anywhere">{task.title}</span>
      {task.review && <ReviewLine review={task.review}/>}
    </button>
    <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{task.owner || task.builderUnit || "No owner"}{age && ` · ${age} ago`}</span>
      <select aria-label={`Move ${task.title}`} className="max-w-24 rounded border bg-background p-1 max-md:h-11"
        value={task.status} onChange={event => move(task, event.target.value)}>
        {COLUMNS.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
      </select>
      {dragStart && <span aria-hidden className="cursor-grab touch-none select-none px-2 py-1 text-base"
        onPointerDown={event => dragStart(event, task)}>⠿</span>}
    </div>
  </li>;
}

function ContinueBuilder({ task, harnesses, launch }) {
  const choices = harnesses.filter(harness => harness !== task.previousHarness);
  const [selected, select] = useState("");
  const [pending, setPending] = useState(false);
  const harness = choices.includes(selected) ? selected : choices[0];
  if (!harness) return null;
  return <form className="flex flex-wrap items-center gap-2 px-2 pb-2" onSubmit={async event => {
    event.preventDefault();
    setPending(true);
    try { await launch(task.id, harness); } finally { setPending(false); }
  }}>
    <select aria-label="Replacement harness" value={harness} disabled={pending} onChange={event => select(event.target.value)}>
      {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
    </select>
    <Button type="submit" size="sm" variant="outline" disabled={pending}>
      {pending ? "Starting…" : "Continue with another agent"}
    </Button>
    <span className="text-xs text-muted-foreground">Runs locally in the existing worktree</span>
  </form>;
}

function BuilderRecovery({ task, recover }) {
  const [replacement, setReplacement] = useState("");
  const [busy, setBusy] = useState(false);
  const { worktree, branch, commits, backup, harness, choices } = task.recovery;
  async function launch(nextHarness) {
    if (busy) return;
    setBusy(true);
    try { await recover(task.id, nextHarness); }
    finally { setBusy(false); }
  }
  return <section aria-label="Builder recovery" className="flex flex-col gap-2 rounded-xl border border-primary/50 p-3 text-xs">
    <p className="font-medium">Builder needs recovery</p>
    {!task.last && <p>No progress update recorded</p>}
    <p className="wrap-anywhere">Worktree {worktree}</p>
    <p className="wrap-anywhere">Branch {branch} · {commits} recorded {commits === 1 ? "commit" : "commits"}</p>
    {backup && <p className="wrap-anywhere">Saved workspace {backup}</p>}
    {task.recovery.sandboxWorkspace && <p>Workspace available to retrieve from the previous sandbox</p>}
    <Button type="button" variant="outline" disabled={busy} onClick={() => launch()}>Restart {harness}</Button>
    <select aria-label="Replacement builder" className="min-h-9 rounded-md border bg-background px-2"
      value={replacement} disabled={busy} onChange={event => setReplacement(event.target.value)}>
      <option value="">Choose a replacement</option>
      {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
    </select>
    <Button type="button" disabled={busy || !replacement} onClick={() => launch(replacement)}>Reassign builder</Button>
  </section>;
}

/** A task question with its choices and answer field, drawn by WaitingItem in Decisions and on the task page; asked says who asked and when. */
export function TaskQuestionCard({ task, decide, skip, compose, fullId, asked, sent }) {
  const [text, setText] = useState("");
  const send = async answer => {
    const value = String(answer).trim();
    if (value && await decide(task.id, value)) setText("");
  };
  const q = task.question;
  // A tapped option says what happens to it; the Answer button does for typed text.
  const tapped = q.options?.includes(sent?.value) ? sent.value : "";
  return <li className={cn(WAITING_CARD, !sent?.done && "border-primary/50")}>
    <TaskMetadata task={task} fullId={fullId}/>
    <button type="button" onClick={() => compose(task.id)} className="w-full text-left max-md:min-h-11 font-medium leading-snug wrap-break-word hover:underline">{task.title}</button>
    <p className="wrap-anywhere">{q.text}</p>
    {asked}
    {q.options?.length > 0 && <div role="group" aria-label="Choices" className="grid gap-2">
      {q.options.map(option => <Button key={option} type="button" size="sm" variant="outline" {...sent?.button(option === tapped ? "submit" : "")}
        className="h-auto min-h-11 min-w-0 justify-between rounded-lg py-2 text-left text-sm whitespace-normal" onClick={() => send(option)}>
        <span className="min-w-0 wrap-anywhere">{option}</span>{option === tapped && sent.word("submit")}
      </Button>)}
    </div>}
    {sent?.done ? sent.result : <form className="flex gap-2" onSubmit={event => { event.preventDefault(); send(text); }}>
      <input value={text} onChange={event => setText(event.target.value)} maxLength={500} aria-label={`Answer for ${task.title}`}
        placeholder={q.options?.length ? "Or type your own answer" : "Your answer"} enterKeyHint="send" readOnly={sent?.locked} className={FIELD}/>
      <Button type="submit" size="sm" className={CONTROL} disabled={!text.trim()} {...sent?.button(tapped ? "" : "submit")}>{(!tapped && sent?.word("submit")) || "Answer"}</Button>
      {skip && <Button type="button" size="sm" variant="ghost" className={cn(CONTROL, "text-muted-foreground")} {...sent?.button("skip")}
        onClick={() => skip(task.id)}>{sent?.word("skip") ?? "Skip"}</Button>}
    </form>}
    {sent?.problem}
  </li>;
}

const Column = memo(function Column({ status, list, now, compose, open, fullId, continuation, recover, inspect, move, dragStart, collapsed, toggle, target }) {
  const heading = <>
    <span aria-hidden className={cn("inline-block size-2 rounded-full", DOT[status])}/>{statusLabel(status)} · {list.length}
  </>;
  return <section aria-label={status} data-task-column={status} className={cn("flex min-w-0 flex-col gap-2",
    !fullId && "min-h-0 snap-start rounded-xl border bg-muted/30 p-2", target && "ring-2 ring-inset ring-ring")}>
    <h2 className="flex shrink-0 items-center gap-2 text-xs font-medium text-muted-foreground">
      {toggle ? <button type="button" aria-expanded={!collapsed} onClick={toggle}
        className="flex w-full items-center gap-2 py-1">
        {heading}<span aria-hidden className="ml-auto">{collapsed ? "+" : "−"}</span>
      </button> : heading}
    </h2>
    {!collapsed && (list.length ? <ul data-keep-scroll={fullId ? undefined : status} className={cn("flex flex-col gap-2", !fullId && "min-h-0 overflow-y-auto overscroll-y-contain")}>{list.map(task => {
      const age = task.last ? ageOf(task.last.at, now) : "";
      return fullId
        ? <Card key={task.id} task={task} age={age} compose={compose} open={open} fullId continuation={continuation} recover={recover}/>
        : <CompactCard key={task.id} task={task} age={age} inspect={inspect} move={move} dragStart={dragStart}/>;
    })}</ul> : <p className="text-xs text-muted-foreground">No {statusLabel(status).toLowerCase()} tasks.</p>)}
  </section>;
});

/** Why a task in review asks nothing of the operator, or "" when its build can be judged or none was submitted. */
function noVerdict({ status, review }) {
  if (status !== "review" || !review) return "";
  if (review.decision) return review.decision.action === "accept" ? "the build was accepted" : "the build was returned";
  return review.stale ? "the branch moved, so it needs a fresh build" : "";
}

/** One Agenda task: its title opens the detail view; below it, who works on it, what it waits for and its last progress. */
function AgendaRow({ task, now, inspect, group, ownerStates }) {
  const owner = task.owner || task.builderUnit;
  // Work under way without an owner is worth noticing; a backlog task has none by nature.
  const ownerless = !owner && ["progress", "blocked"].includes(group);
  const reason = noVerdict(task);
  return <li className={cn(CARD, LAZY)}>
    <button type="button" onClick={() => inspect(task.id)} className="flex w-full min-w-0 items-center text-left font-medium leading-snug wrap-anywhere hover:underline max-md:min-h-11">{task.title}</button>
    <TaskMetadata task={task} showId={false}/>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {group === "backlog" && <span>{statusLabel(task.status)}</span>}
      {group === "stopped" && <span className="flex min-w-0 items-center gap-1.5">{task.owner && <OwnerDot owner={task.owner}/>}{stoppedNote(task, ownerStates, now)}</span>}
      {group !== "stopped" && (owner || ownerless) && <span className="flex min-w-0 items-center gap-1.5 font-mono">
        {task.owner && <OwnerDot owner={task.owner}/>}
        <span className="min-w-0 truncate">{owner || "no owner"}</span>
      </span>}
      {task.ownerRunningJobs > 0 && <span>{plural(task.ownerRunningJobs, "running job")}</span>}
      {task.run && <span className="font-mono">run {task.run}</span>}
      {task.blockers?.length > 0 && <span className="min-w-0 wrap-anywhere">waits on {task.blockers.join(", ")}</span>}
    </div>
    {task.review && <ReviewLine review={task.review}/>}
    {reason && <p className="text-xs text-muted-foreground">{statusLabel(task.status)} · no action for you: {reason}</p>}
    {task.question && !task.question.answer && <p className="text-xs text-muted-foreground wrap-anywhere">Unanswered: {task.question.text}</p>}
    {task.last && task.status !== "done" && <p className="flex min-w-0 gap-2 border-l-2 pl-2 text-xs">
      <span className="line-clamp-3 min-w-0 flex-1 wrap-anywhere">{task.last.text}</span>
      <span className="shrink-0 text-muted-foreground">{ageOf(task.last.at, now)} ago</span>
    </p>}
  </li>;
}

/** An Agenda group: its heading with the full count, and its first rows; Show more adds SHOW_MORE at a time. */
function AgendaGroup({ id, name, dot, first, folded = false, items, count = items.length, row, empty, control }) {
  const [shown, setShown] = useState(first);
  const [open, setOpen] = useState(!folded);
  const heading = <>{dot && <span aria-hidden className={cn("size-2 rounded-full", dot)}/>}{name} · {count}</>;
  const rest = items.length - shown;
  return <section aria-label={name} data-agenda-group={id} className="flex min-w-0 flex-col gap-2">
    <div className="flex items-center justify-between gap-2"><h2 className={cn("flex min-w-0 flex-1 items-center gap-2 text-sm font-medium", id === "waiting" && count ? "text-primary" : "text-muted-foreground")}>
      {folded ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 py-1 max-md:min-h-11">
        {heading}<span aria-hidden className="ml-auto">{open ? "−" : "+"}</span>
      </button> : heading}
    </h2>{control}</div>
    {!items.length && empty && <p className="text-sm text-muted-foreground">{empty}</p>}
    {open && items.length > 0 && <ul className={cn("flex min-w-0 flex-col", id === "waiting" ? "gap-4" : "gap-2")}>{items.slice(0, shown).map(row)}</ul>}
    {open && rest > 0 && <Button type="button" size="sm" variant="outline" className="self-start max-md:min-h-11"
      onClick={() => setShown(shown + SHOW_MORE)}>{rest > SHOW_MORE ? `Show ${SHOW_MORE} more of ${rest}` : `Show ${rest} more`}</Button>}
  </section>;
}

/** The card that stands in for the tasks while they load, when there are none, or when the store cannot be read. */
function StateCard({ title, error = false, busy = false, children }) {
  return <div role={error ? "alert" : "status"} className={cn("mx-auto w-full max-w-3xl shrink-0 rounded-2xl bg-card p-4 text-xs text-muted-foreground shadow-surface wrap-anywhere", error && "border border-destructive/50")}>
    {title && <p className="mb-1 text-sm font-medium text-foreground">{title}</p>}
    {busy && <LoaderCircle aria-hidden className="mr-2 inline size-3.5 animate-spin text-primary motion-reduce:animate-none"/>}{children}
  </div>;
}

/**
 * The default task view: what waits on the operator first, then the tasks by what they need. waiting is this project's
 * part of the one waiting list, so its count is the count every badge shows. A task answered there is not repeated below.
 */
function Agenda({ tasks, invalid, waiting, renderWaiting, answerOf, now, inspect, control, ownerStates }) {
  // One string, so a clock tick that rebuilds waiting does not regroup every task.
  const asked = waiting.filter(item => ["TaskQuestion", "Review"].includes(item.kind)).map(item => item.task.id).join(" ");
  const groups = useMemo(() => {
    const above = new Set(asked.split(" "));
    const rows = Map.groupBy(sortTasks(tasks.filter(task => !above.has(task.id))), task => agendaGroup(task, ownerStates));
    rows.get("done")?.sort((a, b) => (b.updated || 0) - (a.updated || 0));
    return rows;
  }, [tasks, asked, ownerStates]);
  return <div data-agenda data-keep-scroll="agenda" className={cn("mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-5 overflow-y-auto overscroll-y-contain pb-4", control && "-mt-2.5 pt-2.5")}>
    <AgendaGroup id="waiting" name="Waiting on you" control={control} first={WAITING_SHOWN} items={waiting} count={waiting.filter(item => !answerOf?.(item)?.done).length} empty={invalid ? "Unknown while the task store is invalid." : "Nothing waits on you."}
      row={item => <li key={item.key} className="min-w-0">{renderWaiting(item)}</li>}/>
    {!tasks.length && <StateCard title="No tasks yet">File one with <span className="font-mono">temmo task add</span>, or let a factory run scout one. New tasks show here as soon as the store changes.</StateCard>}
    {AGENDA.map(([id, name, dot, first, folded]) => groups.get(id) && <AgendaGroup key={id} id={id} name={name} dot={dot} first={first} folded={folded}
      items={groups.get(id)} row={task => <AgendaRow key={task.id} task={task} now={now} inspect={inspect} group={id} ownerStates={ownerStates}/>}/>)}
  </div>;
}

/** One accepted build: the task it shipped, the landed commit, and what the review packet said changed. */
function ShippedRow({ item, now }) {
  const changes = Array.isArray(item.files) && item.files.length ? `${plural(item.files.length, "file")} +${item.insertions || 0}/-${item.deletions || 0}` : "";
  return <li className={cn(CARD, "gap-1")}>
    <div className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{ageOf(item.at, now)} ago</span>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="font-mono">{item.id}</span>
      {item.commit && <span className="font-mono [overflow-wrap:anywhere]">{String(item.commit).slice(0, 12)}</span>}
      {item.branch && <span className="min-w-0 truncate font-mono">{item.branch}</span>}
      {changes && <span>{changes}</span>}
    </div>
    {(item.criteria || item.check) && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.criteria || item.check}</p>}
  </li>;
}

/**
 * What shipped since the operator last checked in: builds whose review was accepted, newest first. Awaiting-merge
 * stays out (an undecided packet is not shipped); Mark seen moves the cut-off to now.
 */
function ShippedList({ board, now, markSeen }) {
  const [busy, setBusy] = useState(false);
  const shipped = board?.shipped ?? [];
  return <div data-keep-scroll="shipped" className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 overflow-y-auto pb-2">
    <div className="flex min-w-0 items-center gap-2">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">{shipped.length ? `${plural(shipped.length, "build")} accepted since you last looked` : "Nothing has landed since you last looked."}</p>
      {shipped.length > 0 && <Button type="button" size="sm" variant="outline" className="h-8 shrink-0 max-md:h-11" disabled={busy}
        onClick={async () => { setBusy(true); try { await markSeen?.(); } finally { setBusy(false); } }}>Mark seen</Button>}
    </div>
    {shipped.length ? <ul className="flex flex-col gap-2">{shipped.map(item => <ShippedRow key={item.id} item={item} now={now}/>)}</ul>
      : <p className="text-xs text-muted-foreground">Accepted builds show here until you mark them seen.</p>}
  </div>;
}

export function TaskBoard({ project, board, ownerDot = () => null, ownerStates = EMPTY_STATES, now, open, compose, waiting = [], renderWaiting, answerOf, review: decideReview, taskId, back, continuation, recover, inspect, move, landControl, outcomeControls, markSeen, ViewMenu }) {
  const filterKey = "task filter " + project;
  const [filter, setFilter] = useState(() => views.get(filterKey, "all"));
  const viewKey = "task view " + project;
  const [view, setView] = useState(() => views.get(viewKey) || "agenda");
  const [doneOpen, setDoneOpen] = useState(false);
  const [target, setTarget] = useState(null);
  const lane = useRef(null);
  const stopDrag = useRef(null);
  const moving = useRef(new Set());
  useEffect(() => () => stopDrag.current?.(), [filter, taskId, view]);

  const moveRef = useRef(move);
  const inspectRef = useRef(inspect);
  useEffect(() => { moveRef.current = move; inspectRef.current = inspect; });
  const inspectTask = useCallback(id => inspectRef.current(id), []);
  const toggleDone = useCallback(() => setDoneOpen(value => !value), []);

  const moveCard = useCallback(async (task, status) => {
    if (status === task.status || moving.current.has(task.id)) return;
    moving.current.add(task.id);
    try { await moveRef.current(task.id, status); }
    finally { moving.current.delete(task.id); }
  }, []);

  const dragStart = useCallback((event, task) => {
    if (!event.isPrimary || event.button !== 0 || stopDrag.current) return;
    const rail = lane.current;
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    let { clientX: x, clientY: y } = event;
    const columnAt = () => {
      const column = document.elementFromPoint(x, y)?.closest("[data-task-column]");
      return rail.contains(column) ? column.dataset.taskColumn : null;
    };
    const track = next => {
      x = next.clientX;
      y = next.clientY;
      setTarget(columnAt());
    };
    const timer = window.setInterval(() => {
      const bounds = rail.getBoundingClientRect();
      if (y < bounds.top || y > bounds.bottom) return;
      if (x >= bounds.left && x < bounds.left + 32) rail.scrollLeft -= 14;
      else if (x <= bounds.right && x > bounds.right - 32) rail.scrollLeft += 14;
      setTarget(columnAt());
    }, 30);
    const stop = () => {
      window.clearInterval(timer);
      handle.removeEventListener("pointermove", track);
      handle.removeEventListener("pointerup", drop);
      handle.removeEventListener("lostpointercapture", stop);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      delete rail.dataset.dragging;
      stopDrag.current = null;
      setTarget(null);
    };
    const drop = next => {
      track(next);
      const status = columnAt();
      stop();
      if (status) moveCard(task, status);
    };
    stopDrag.current = stop;
    rail.dataset.dragging = "true";
    handle.setPointerCapture(pointer);
    handle.addEventListener("pointermove", track);
    handle.addEventListener("pointerup", drop);
    handle.addEventListener("lostpointercapture", stop);
  }, [moveCard]);

  // An unreadable store sends no tasks, so the page keeps the last ones it read for this project.
  const good = useRef(null);
  useEffect(() => { if (board && !board.error) good.current = { project, board }; }, [board, project]);
  const kept = board?.error && good.current?.project === project ? good.current.board : null;
  const shown = kept || board;
  const tasks = useMemo(() => shown?.tasks || [], [shown]);
  const columns = useMemo(() => columnsOf(tasks, filter), [tasks, filter]);
  const counts = useMemo(() => countsOf(tasks), [tasks]);
  const clock = useMemo(() => boardClock(tasks, now), [tasks, now]);
  const composeRef = useRef(compose);
  const openRef = useRef(open);
  const recoverRef = useRef(recover);
  useEffect(() => { composeRef.current = compose; openRef.current = open; recoverRef.current = recover; });
  const openOwner = useCallback(address => openRef.current(address), []);
  const message = useCallback(id => composeRef.current(id), []);
  const recoverTask = useCallback((id, harness) => recoverRef.current?.(id, harness), []);
  const task = taskId && tasks.find(item => item.id === taskId);
  const pickView = id => { views.set(viewKey, id); setView(id); };
  const viewControl = ViewMenu && <ViewMenu views={VIEWS} view={view} setView={pickView}/>;
  // The Agenda holds the button beside its first heading; every other screen of the board gives it a line.
  const inAgenda = view === "agenda" && board !== null && (kept || !board?.error);
  return <OwnerDots.Provider value={ownerDot}><section key={taskId || "board"} aria-label="Task board" data-keep-scroll={taskId ? "task " + taskId : undefined} className={cn("mx-auto flex min-h-0 w-full flex-1 flex-col gap-4 px-3 py-4",
    taskId ? "max-w-6xl overflow-y-auto overscroll-contain" : "overflow-hidden", ViewMenu && !taskId && "px-2")}>
    {board?.error && <StateCard error title="Task store is invalid">{board.error}. {kept && "The tasks below are the last good copy. "}Fix the file or restore it; this page reloads on its own. Task questions and builds cannot be answered until then.</StateCard>}
    {taskId ? <>
      <Button type="button" size="sm" variant="outline" className="self-start max-md:h-11" onClick={back}>Back to tasks</Button>
      {/* An answer has to be written to the store, so an unreadable one disables the cards' controls. */}
      <fieldset disabled={Boolean(board?.error)} className="contents">
      {task?.question && !task.question.answer && renderWaiting?.({ kind: "TaskQuestion", key: "task:" + task.id, project, from: task.question.by, time: task.question.at / 1000, task, taskRow: task })}
      {task?.review && decideReview && <ul><ReviewTask task={task} review={task.review} decide={decideReview} sent={answerOf?.({ kind: "Review", project, taskRow: task })}/></ul>}
      </fieldset>
      {task ? <Column status={task.status} list={[task]} fullId now={clock} compose={message} open={openOwner} continuation={continuation} recover={recover && recoverTask}/>
        : board && !board.error && <p role="status">Task #{taskId} was not found.</p>}
    </> : <>
      <div className="mx-auto flex max-h-[30dvh] w-full max-w-3xl shrink-0 flex-col gap-4 overflow-y-auto overscroll-y-contain empty:hidden">
        {landControl}
        {outcomeControls && <OutcomeCards outcomes={shown?.outcomes} tasks={tasks} inspect={inspect} controls={outcomeControls}/>}
      </div>
      {/* Home's joined switch (.fleet-tabs in shadcn.css). */}
      {ViewMenu ? !inAgenda && <div className="flex shrink-0 justify-end">{viewControl}</div> : <div className="fleet-tabs mx-auto w-full max-w-3xl shrink-0">
        <div role="group" aria-label="View">
          {VIEWS.map(([id, name]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => pickView(id)}>{name}</button>)}
        </div>
      </div>}
      {board === null ? <StateCard busy>Reading the task store for {project}.</StateCard> : view === "graph" ? <TaskGraph tasks={tasks} open={open}/> : view === "shipped" ? <ShippedList board={shown} now={clock} markSeen={markSeen}/> : view === "agenda"
        ? inAgenda && <Agenda control={viewControl} tasks={tasks} invalid={Boolean(board?.error)} waiting={waiting} renderWaiting={renderWaiting} answerOf={answerOf} now={clock} inspect={inspectTask} ownerStates={ownerStates}/>
        : <>
        <div role="group" aria-label="Filter by status" className="flex shrink-0 flex-wrap gap-2">
          {FILTERS.map(status => <Button key={status} type="button" size="sm" variant={filter === status ? "secondary" : "outline"}
            aria-pressed={filter === status} className={cn("h-8 rounded-md", filter === status && "border-foreground/40")} onClick={() => {
              views.set(filterKey, status === "all" ? "" : status);
              stopDrag.current?.();
              setFilter(status);
              if (lane.current) lane.current.scrollLeft = 0;
            }}>
            {status === "all" ? "All" : statusLabel(status)} · {status === "all" ? tasks.length : counts[status]}
          </Button>)}
        </div>
        <div ref={lane} aria-label="Status columns" tabIndex={filter === "all" ? 0 : undefined}
          className={cn("grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] items-stretch gap-3 pb-2", filter === "all" &&
            "auto-cols-[85%] grid-flow-col snap-x snap-mandatory overflow-x-auto overscroll-x-contain data-[dragging=true]:snap-none sm:auto-cols-[minmax(13rem,1fr)]")}>
          {columns.map(([status, list]) => <Column key={status} status={status} list={list} now={clock}
            inspect={inspectTask} move={moveCard} dragStart={filter === "all" ? dragStart : null} target={target === status}
            collapsed={status === "done" && filter === "all" && !doneOpen}
            toggle={status === "done" && filter === "all" ? toggleDone : undefined}/>)}
        </div>
      </>}
    </>}
  </section></OwnerDots.Provider>;
}
