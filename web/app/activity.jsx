"use client";
import { ArrowRightLeft, Bot, Check, ChevronRight, CircleAlert, CirclePlay, CircleStop, Eraser, FileText, Globe, ListTodo, LoaderCircle, Minimize2, Paperclip, Pencil, Plug, Search, SquareArrowOutUpRight, Terminal, TriangleAlert, Wrench } from "lucide-react";
import { useMemo, useState } from "react";
import { CodeBlockCode } from "@/components/ui/code-block";
import { MessageContent } from "@/components/ui/message";
import { cn } from "@/lib/utils";
import { SPINE, groupLabel } from "@/lib/chat-turns";
import { clearText, compactionText, modelText } from "@/lib/compaction-view";
import { activeAgents, failureReason, inputBlocks, readableText, resultLanguage, runState, spawnedSession, subagentLabel, subagentModel, summarize } from "@/lib/activity-rows";
import { toolDiff } from "@/lib/tool-diff";
import { elapsed } from "@/lib/thread-groups";
import { ChoiceCard, askedQuestions } from "./cards";
import { Counts, ToolDiff } from "./tool-diff";
import { HarnessMark } from "./agent-mark";
import { SpineRail, harnessTint, peerOf, short } from "./chat-shared";

const PREVIEW_LINES = 3;
// Up to this many tool uses in a run show as their own rows; a longer run folds into one.
const FLAT_TOOLS = 3;
const SHELL = /^(bash|shell|exec_command|run_terminal_cmd|run_terminal_command|terminal)/i;
const ROW = "flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm";
const TOOL_ICONS = [
  [/spawn_agent$/i, Bot],
  [SHELL, Terminal],
  [/^(read|view|cat|read_file)/i, FileText],
  [/(edit|write|patch|apply_patch|multiedit|notebookedit|delete_file|search_replace)/i, Pencil],
  [/(grep|glob|search|find|ls|list|target_file)/i, Search],
  [/^web|fetch|browser/i, Globe],
  [/^mcp/i, Plug],
  [/^(task|agent|spawn_agent)/i, Bot],
  [/todo|plan/i, ListTodo],
];

const CODE = "font-mono [overflow-wrap:anywhere] [&_pre]:whitespace-pre-wrap [&_pre]:font-mono";
// Subagent runs the operator expanded, kept for the page's lifetime.
const expandedRuns = new Set();
const iconOf = tool => TOOL_ICONS.find(([pattern]) => pattern.test(tool || ""))?.[1] || Wrench;
const sizeOf = bytes => bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + " MB" : bytes >= 1024 ? Math.round(bytes / 1024) + " KB" : bytes + " B";

// Highlighted code once rendered; language is a fence name or file extension.
function Code({ code, language, className }) {
  return <CodeBlockCode code={code} language={language} className={cn(CODE, "text-xs [&>pre]:px-2.5 [&>pre]:py-1.5", className)}/>;
}

function Result({ item, input }) {
  const [open, setOpen] = useState(false);
  const text = item.output || "";
  const lines = text.split("\n");
  const preview = lines.slice(0, PREVIEW_LINES).join("\n");
  const more = lines.length > PREVIEW_LINES || preview.length > 240;
  const error = item.type === "error";
  const language = error ? "" : resultLanguage(item.tool, input, text);
  return <div className={cn("min-w-0 rounded-lg border text-xs", error && "border-destructive/50 bg-destructive/10")}>
    {more ? <details className="group" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary aria-label={error ? "Error details" : "Tool result"} className="flex cursor-pointer list-none items-start gap-1.5 px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-0.5 size-3.5 shrink-0 transition-transform group-open:rotate-90"/>
        <pre className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap font-mono [overflow-wrap:anywhere] group-open:hidden">{preview}</pre>
        <span className="hidden text-muted-foreground group-open:inline">{error ? "Error" : "Result"} · {lines.length} lines</span>
      </summary>
      {open && <Code code={text} language={language} className="max-h-96 overflow-auto border-t"/>}
    </details> : text ? <Code code={text} language={language}/> : <pre className="px-2.5 py-1.5 font-mono">(no output)</pre>}
    {item.attachment && <a href={"/api/file/" + item.attachment.file} target="_blank" rel="noreferrer"
      className="flex items-center gap-1.5 border-t px-2.5 py-1.5 font-medium underline-offset-2 hover:underline">
      <Paperclip className="size-3.5"/>Full output ({sizeOf(item.attachment.size)})
    </a>}
  </div>;
}

function FailedToolCall({ tool, output }) {
  const [open, setOpen] = useState(false);
  const name = tool || "tool";
  const text = output || "";
  const reason = failureReason(text);
  return <details data-failed-tool className="group min-w-0 rounded-lg border border-destructive/50 bg-destructive/10 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={"Failed " + name} className="flex min-h-11 cursor-pointer list-none items-start gap-2 px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true"/>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{name}</span>
          <span className="text-xs font-medium text-destructive">Failed</span>
        </span>
        <span className="mt-0.5 block text-xs text-foreground [overflow-wrap:anywhere]">{reason}</span>
      </span>
      <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"/>
    </summary>
    {open && <pre className="max-h-96 overflow-auto border-t border-destructive/40 px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{text || "(no output)"}</pre>}
  </details>;
}

const diffOf = item => toolDiff(item.tool, item.input, item.result?.output);
const lastLine = text => (text || "").trimEnd().split("\n").at(-1).trim();

/** The added and removed lines of several tool uses, or null when none is an edit. */
function countsOf(items) {
  const files = items.flatMap(item => diffOf(item)?.files || []);
  return files.length ? { added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0) } : null;
}

/** One tool use as one flat row: its name, its command or path and an edit's line counts; a tap shows the input and the result. */
function ToolCall({ item, live = false, openSession }) {
  const [open, setOpen] = useState(false);
  const diff = useMemo(() => diffOf(item), [item.tool, item.input, item.result?.output]);
  // An AskUserQuestion call shows its questions as a read-only card; a pending one is answered from its approval card.
  const questions = askedQuestions(item.tool, item.input);
  if (questions) return <div className="flex min-w-0 flex-col gap-1.5">
    <ChoiceCard questions={questions} title="AskUserQuestion"/>
    {item.result?.type === "error" ? <FailedToolCall tool={item.tool} output={item.result.output}/> : item.result && <Result item={item.result} input={item.input}/>}
  </div>;
  if (item.result?.type === "error") return <FailedToolCall tool={item.tool} output={item.result.output}/>;
  const running = live && !item.result;
  const Icon = running ? LoaderCircle : iconOf(item.tool);
  const summary = diff ? diff.files.map(file => file.path).join(", ") : summarize(item.input);
  const blocks = open && !diff ? inputBlocks(item.tool, item.input) : [];
  const child = openSession && spawnedSession(item);
  const outcome = !open && SHELL.test(item.tool || "") && lastLine(item.result?.output);
  return <div className="flex min-w-0 flex-col gap-1.5">
    <div className="flex min-w-0 items-center gap-1.5">
      <button type="button" data-tap data-tool-row aria-expanded={open} aria-label={groupLabel({ steps: 1, tools: [item.tool || "tool"], rows: [item] })} onClick={() => setOpen(!open)} className={ROW}>
        <Icon className={cn("size-4 shrink-0", running ? "animate-spin text-live motion-reduce:animate-none" : "text-muted-foreground")}/>
        <span className="max-w-[60%] shrink-0 truncate font-medium">{item.tool || "tool"}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{summary}</span>
        {diff && <Counts {...countsOf([item])} className="text-xs"/>}
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
      </button>
      {child && <GoToAgent label={"Go to spawned agent " + child} onClick={() => openSession(child)}/>}
    </div>
    {outcome && <p data-tool-outcome className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
      <Check aria-hidden className="size-3.5 shrink-0"/><span className="min-w-0 truncate font-mono">{outcome}</span>
    </p>}
    {open && <div className="max-h-96 overflow-auto rounded-lg border">
      {diff ? <div className="p-2"><ToolDiff files={diff.files} truncated={diff.truncated}/></div>
        : blocks.length ? blocks.map((block, i) => <Code key={i} code={block.code} language={block.language} className={i > 0 && "border-t"}/>)
        : <pre className="px-2.5 py-1.5 font-mono text-xs">(no input)</pre>}
    </div>}
    {open && item.result && <Result item={item.result} input={item.input}/>}
  </div>;
}

function Body({ item, live, openSession }) {
  switch (item.type) {
    case "prompt":
      return <MessageContent markdown className="bubble ml-auto max-w-[90%] rounded-2xl rounded-tr-md border border-primary/25 bg-primary/10 px-3 py-1.5 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">{readableText(item.input).text}</MessageContent>;
    case "text":
      // No box: the turn spine already marks the agent's own narration.
      return <MessageContent markdown className="bubble max-w-full bg-transparent p-0 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">{readableText(item.output).text}</MessageContent>;
    case "tool_call":
      return <ToolCall item={item} live={live} openSession={openSession}/>;
    case "tool_result":
      // A harness that reports only the result still gets the one row per tool use.
      return item.tool ? <ToolCall item={{ ...item, result: item }} openSession={openSession}/> : <Result item={item} input={item.input}/>;
    case "error":
      // A failed call keeps the tool and the outcome on the collapsed row. The full error opens on tap.
      return item.tool
        ? <FailedToolCall tool={item.tool} output={item.output}/>
        : <Result item={item} input={item.input}/>;
    default: {
      const Icon = { start: CirclePlay, compact: Minimize2, clear: Eraser, model: Bot, limit: CircleAlert, handoff: ArrowRightLeft }[item.type] || CircleStop;
      const label = item.type === "clear" ? clearText(item.clear) : item.type === "model" && item.modelSwitch ? modelText(item.modelSwitch)
        : compactionText(item.compaction) || item.input || item.type;
      return <>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon className="size-3.5"/>{label}</p>
        {item.output && <MessageContent markdown className="bubble max-w-full rounded-2xl rounded-tl-md border border-dashed bg-muted/30 px-3 py-1.5 text-sm leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">{item.output}</MessageContent>}
      </>;
    }
  }
}

// One collapsed row per subagent run; tapping it shows the run's own rows, indented.
function SubagentRun({ row, when, now, goRun }) {
  const [open, setOpen] = useState(() => expandedRuns.has(row.id));
  const toggle = () => { if (open) expandedRuns.delete(row.id); else expandedRuns.add(row.id); setOpen(!open); };
  const state = runState(row, now);
  const label = "Subagent · " + subagentLabel(row, now) + (row.description ? " · " + row.description : "");
  return <div className="flex min-w-0 flex-col gap-2" data-run-state={state}>
    <div className="flex min-w-0 items-center gap-1.5">
      <button type="button" aria-expanded={open} onClick={toggle}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm">
        {state === "running" ? <LoaderCircle className="size-4 shrink-0 animate-spin text-live"/> : <Bot className="size-4 shrink-0 text-muted-foreground"/>}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}/>
      </button>
      {goRun && <GoToAgent label={"Go to subagent " + (row.kind || "agent")} onClick={() => goRun(row)}/>}
    </div>
    {open && <div data-subagent={row.run} className="ml-3 flex min-w-0 flex-col gap-3 border-l pl-3">
      {row.rows.map(item => <ActivityRow key={item.id} row={item} when={when} nested/>)}
    </div>}
  </div>;
}

/** A run of tool uses between two messages: a short run as its own rows, a longer one folded into one row. The live run stays open. */
function ToolGroupRun({ row, when, now, goRun, openSession }) {
  const [manual, setManual] = useState(null);
  const open = manual ?? row.live;
  const list = row.rows.map(item => <ActivityRow key={item.id} row={item} when={when} now={now} goRun={goRun} openSession={openSession} live={row.live} nested/>);
  if (row.rows.length <= FLAT_TOOLS) return <div data-group={row.id} className="flex min-w-0 flex-col gap-2">{list}</div>;
  // A folded run keeps the Go-to button of each session it started.
  const children = openSession && !open ? [...new Set(row.rows.map(spawnedSession).filter(Boolean))] : [];
  const counts = countsOf(row.rows);
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex min-w-0 items-center gap-1.5">
      <button type="button" data-tap aria-expanded={open} onClick={() => setManual(!open)} className={ROW}>
        {row.live ? <LoaderCircle className="size-4 shrink-0 animate-spin text-live motion-reduce:animate-none"/> : <Wrench className="size-4 shrink-0 text-muted-foreground"/>}
        <span className="min-w-0 flex-1 truncate">{groupLabel(row)}</span>
        {counts && <Counts {...counts} className="text-xs"/>}
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
      </button>
      {children.map(child => <GoToAgent key={child} label={"Go to spawned agent " + child} onClick={() => openSession(child)}/>)}
    </div>
    {open && <div data-group={row.id} className="flex min-w-0 flex-col gap-2">{list}</div>}
  </div>;
}

/** Small "Go to agent" button used wherever an agent or subagent is referenced. */
export function GoToAgent({ label = "Go to agent", onClick, className }) {
  return <button type="button" aria-label={label} title={label} onClick={event => { event.stopPropagation(); onClick(); }}
    className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground", className)}>
    <SquareArrowOutUpRight className="size-3.5"/>
  </button>;
}

/** An agent's row on its turn spine; a continued row sits closer to the one above. */
function Spine({ row, continued, className, children }) {
  return <article data-type={row.type} data-agent={row.agent} data-spine={peerOf(row.agent)} className={cn("relative flex min-w-0 flex-col gap-1.5 pl-3.5", continued && "-mt-3", className)}>
    <SpineRail agent={row.agent} continued={continued}/>
    {children}
  </article>;
}

/** Who speaks, once per turn: harness glyph, short id in the harness tint, and when. */
function TurnHead({ row, label, when }) {
  return <div data-turn-head className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
    <HarnessMark peer={peerOf(row.agent)}/>
    <span title={row.agent} className={cn("min-w-0 truncate font-mono font-semibold", harnessTint(peerOf(row.agent)))}>{short(row.agent)}</span>
    {label && <span className="shrink-0">· {label}</span>}
    {row.time > 0 && <time className="shrink-0" dateTime={new Date(row.time * 1000).toISOString()}>· {when(row.time * 1000)}</time>}
  </div>;
}

/** One activity row; goRun opens a subagent run, openSession a session spawn_agent started; nested rows sit inside another row's spine, continued ones follow the same agent's row. */
export function ActivityRow({ row, when, now, goRun, openSession, live = false, nested = false, continued = false }) {
  const spined = !nested && Boolean(row.agent) && SPINE.has(row.type);
  const label = row.type === "text" ? readableText(row.output).label || row.tool : "";
  const body = row.type === "subagent" ? <SubagentRun row={row} when={when} now={now} goRun={goRun}/>
    : row.type === "group" ? <ToolGroupRun row={row} when={when} now={now} goRun={goRun} openSession={openSession}/>
    : <Body item={row} live={live} openSession={openSession}/>;
  if (spined) return <Spine row={row} continued={continued}>
    {!continued && <TurnHead row={row} label={label} when={when}/>}
    {body}
  </Spine>;
  return <article data-type={row.type} data-agent={row.agent} className={cn("flex min-w-0 flex-col gap-1", row.type === "prompt" && "items-end")}>
    {!nested && <div className="flex max-w-full items-center gap-1.5 text-xs text-muted-foreground">
      {row.type === "prompt" && <span className="font-medium text-foreground">Prompt</span>}
      {row.time > 0 && <time className="shrink-0" dateTime={new Date(row.time * 1000).toISOString()}>{when(row.time * 1000)}</time>}
    </div>}
    {body}
  </article>;
}

/** "Working now" with each agent running: the session with an open tool call, and its running subagents. */
export function Working({ rows, now, agents = [] }) {
  const busy = activeAgents(rows, now);
  const [open, setOpen] = useState(false);
  if (!busy.length) return null;
  const sessions = busy.filter(item => !item.kind);
  const runs = rows.filter(row => row.type === "subagent" && runState(row, now) === "running");
  return <div role="status" className="flex min-w-0 flex-col gap-2 text-sm text-muted-foreground">
    {sessions.length > 0 && <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <LoaderCircle className="size-4 animate-spin text-live motion-reduce:animate-none"/>Working now
      {sessions.map(item => <span key={item.key} data-agent={item.agent} title={item.agent} className="inline-flex items-center gap-1 font-mono text-xs text-foreground"><HarnessMark peer={peerOf(item.agent)} className="size-3.5"/>{short(item.agent)}</span>)}
    </p>}
    {runs.length > 0 && <div className="flex min-w-0 flex-col gap-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm text-foreground">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-live motion-reduce:animate-none"/>
        <span className="min-w-0 flex-1 truncate">{runs.length === 1 ? "1 subagent working" : runs.length + " subagents working"}{" · " + [...new Set(runs.map(run => run.kind || "agent"))].join(", ")}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
      </button>
      {open && <ul aria-label="Working subagents" className="ml-3 flex min-w-0 flex-col gap-2 border-l pl-3">
        {runs.map(run => <li key={run.id}><WorkingRun run={run} parent={agents.find(agent => agent.id === run.agent)} now={now}/></li>)}
      </ul>}
    </div>}
  </div>;
}

/** One running subagent; it expands to its task, status, running time and newest step. */
function WorkingRun({ run, parent, now }) {
  const [open, setOpen] = useState(false);
  const model = subagentModel(run, parent);
  const took = elapsed(now - (run.time || 0) * 1000);
  return <div className="flex min-w-0 flex-col gap-1" data-run={run.run}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left text-sm hover:bg-accent">
      <ChevronRight className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
      <HarnessMark peer={String(parent?.peer || peerOf(run.agent || ""))} className="size-3.5"/>
      <span className="min-w-0 flex-1 truncate"><span className="text-foreground">{run.kind || "agent"}</span>{model && <span data-model> · {model}</span>}{run.description && " · " + run.description}</span>
      <span className="shrink-0 text-xs tabular-nums">{took}</span>
    </button>
    {open && <dl className="ml-6 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      <dt>Task</dt><dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">{run.description || "No task summary"}</dd>
      <dt>Status</dt><dd className="text-foreground">running · {run.steps === 1 ? "1 step" : (run.steps || 0) + " steps"}</dd>
      <dt>Running for</dt><dd className="text-foreground">{took}</dd>
      {model && <><dt>Model</dt><dd className="text-foreground">{model}</dd></>}
      <dt>In</dt><dd className="min-w-0 truncate font-mono text-foreground">{run.agent}</dd>
      {run.last && <><dt>Last step</dt><dd className="min-w-0 truncate font-mono text-foreground">{run.last.tool} {run.last.summary}</dd></>}
    </dl>}
  </div>;
}
