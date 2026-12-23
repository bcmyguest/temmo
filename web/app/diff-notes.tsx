"use client";
// Notes on the lines of a session's diff: picking lines, writing the note, and sending them all to the agent as one message.
// They live in this browser per session (web/lib/diff-notes.ts) and stay until they are sent or removed.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquarePlus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NOTES_PREFIX, anchorAt, anchorText, excess, firstChange, hasMoved, notesMessage, pickedLines, readNotes, type DiffNote, type Lines, type NoteBook, type NoteDraft, type PickedRange, type Side } from "@/lib/diff-notes";
import type { DiffEntry } from "../../lib/diff-files";
import type { TurnRow } from "../../lib/turn-rows";
import { PatchBody } from "./tool-diff";

/** The agent the notes go to; send answers "draftHeld" while its terminal holds an unsent draft. */
export type NotesAgent = { name: string; send: (body: string, sendAnyway: boolean) => Promise<boolean | "draftHeld"> };
export type Notes = ReturnType<typeof useNotes>;

const EMPTY: NoteBook = { notes: [] };
const FIELD = "h-8 rounded-md border bg-card px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring max-md:h-11 max-md:text-base";
const TOUCH = "max-md:min-h-11";

const sideOf = (side: Side) => side === "old" ? "deletions" as const : "additions" as const;
const renderNote = ({ metadata }: { metadata: DiffNote }) =>
  <p data-diff-note className="border-y bg-muted px-3 py-2 font-sans text-sm break-words whitespace-pre-wrap text-foreground"><span className="sr-only">Your note: </span>{metadata.text}</p>;

/** One session's notes, and the actions on them. files and turn are what the Diff tab shows; ready once that diff is loaded. */
export function useNotes(owner: string[], files: DiffEntry[], turn: TurnRow | undefined, ready: boolean) {
  const key = NOTES_PREFIX + JSON.stringify(owner);
  const [state, setState] = useState<{ key: string; book: NoteBook; unsaved: boolean }>({ key: "", book: EMPTY, unsaved: false });
  const [focus, setFocus] = useState(0);
  const now = useRef(state);
  const view = turn?.id;
  const book = state.key === key ? state.book : EMPTY;
  const show = useCallback((next: typeof state) => { now.current = next; setState(next); }, []);
  useEffect(() => {
    const load = () => {
      let stored = null;
      try { stored = localStorage.getItem(key); } catch { /* A refused storage starts empty. */ }
      show({ key, book: readNotes(stored), unsaved: false });
    };
    const changed = (event: StorageEvent) => { if (event.key === key) load(); };
    load();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key, show]);
  const update = useCallback((change: (book: NoteBook) => NoteBook) => {
    const next = change(now.current.key === key ? now.current.book : EMPTY);
    let unsaved = false;
    try {
      if (next.notes.length || next.draft) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch { unsaved = true; }
    show({ key, book: next, unsaved });
  }, [key, show]);
  // Marks the notes of this view against the diff on screen; a note keeps its line numbers whatever the diff does.
  useEffect(() => {
    if (!ready) return;
    const check = (note: DiffNote) => note.turn?.id === view && hasMoved(note, files.find(file => file.path === note.path)?.patch) !== Boolean(note.moved);
    if (book.notes.some(check)) update(prev => ({ ...prev, notes: prev.notes.map(note => check(note) ? { ...note, moved: !note.moved } : note) }));
  }, [ready, view, files, book.notes, update]);
  const point = useCallback((path: string, patch: string, at: Lines) => {
    update(prev => ({ ...prev, draft: { text: "", ...prev.draft, path, ...at, anchor: anchorAt(path, patch, at.side, at.start, at.end), turn: turn && { id: turn.id, at: turn.at } } }));
  }, [update, turn]);
  const open = useCallback((path: string, patch: string, at: Lines) => {
    point(path, patch, at);
    setFocus(count => count + 1);
  }, [point]);
  const edit = (note: DiffNote) => {
    const { path, side, start, end, text, turn } = note;
    update(prev => ({ ...prev, draft: { path, side, start, end, text, turn, anchor: note, editing: note.id } }));
    setFocus(count => count + 1);
  };
  return { book, view, files, focus, unsaved: state.unsaved, update, point, open, edit };
}

/** One file's patch whose line numbers pick lines, with the notes written on them and a button for keyboard and touch. */
export function NotedPatch({ path, patch, split, notes }: { path: string; patch: string; split: boolean; notes: Notes }) {
  const { book: { notes: all, draft }, view, open } = notes;
  const annotations = useMemo(() => all.filter(note => note.path === path && note.turn?.id === view && !note.moved)
    .map(note => ({ side: sideOf(note.side), lineNumber: note.end, metadata: note })), [all, path, view]);
  const { side, start, end } = draft?.anchor && draft.path === path && draft.turn?.id === view ? draft : {};
  const selected = useMemo(() => side && start && end ? { start, end, side: sideOf(side) } : null, [side, start, end]);
  const pick = useCallback((range: PickedRange | null) => { if (range) open(path, patch, pickedLines(patch, range)); }, [open, path, patch]);
  const first = useMemo(() => firstChange(patch), [patch]);
  return <>
    <PatchBody patch={patch} split={split} onPick={pick} lineAnnotations={annotations} renderAnnotation={renderNote} selectedLines={selected}/>
    {first && <div className="border-t p-1.5">
      <Button type="button" variant="ghost" size="sm" data-add-note className={TOUCH} aria-label={"Add a note on " + path} onClick={() => open(path, patch, first)}>
        <MessageSquarePlus aria-hidden/>Add a note</Button>
    </div>}
  </>;
}

function NoteForm({ draft, notes }: { draft: NoteDraft; notes: Notes }) {
  const { update, point, view, files, focus } = notes;
  const text = useRef<HTMLTextAreaElement>(null);
  const [refused, setRefused] = useState("");
  const patch = draft.turn?.id === view ? files.find(file => file.path === draft.path)?.patch : undefined;
  useEffect(() => { if (focus) text.current?.focus({ preventScroll: true }); }, [focus]);
  const aim = (change: Partial<Lines>) => { if (patch !== undefined) point(draft.path, patch, { side: draft.side, start: draft.start, end: draft.end, ...change }); };
  function close(next: (book: NoteBook) => NoteBook) {
    update(prev => ({ ...next(prev), draft: undefined }));
    [...document.querySelectorAll<HTMLElement>("[data-diff-file]")].find(card => card.dataset.diffFile === draft.path)
      ?.querySelector<HTMLElement>("[data-add-note]")?.focus({ preventScroll: true });
  }
  function save() {
    const { anchor, turn, editing } = draft;
    if (!anchor) return setRefused("Pick lines this diff shows.");
    if (!draft.text.trim()) return setRefused("Write the note first.");
    close(({ notes: all }) => {
      const old = all.find(note => note.id === editing);
      const note: DiffNote = { ...old, ...anchor, id: old?.id ?? crypto.randomUUID(), text: draft.text.trim(), ...(turn ? { turn } : {}) };
      return { notes: old ? all.map(item => item === old ? note : item) : [...all, note] };
    });
  }
  const line = (name: "start" | "end", label: string) => <input type="number" inputMode="numeric" min={1} aria-label={label} value={draft[name] || ""} disabled={patch === undefined}
    onChange={event => aim({ [name]: event.target.valueAsNumber || 0 })} className={FIELD + " w-18 font-mono"}/>;
  return <form aria-label="Note" className="flex flex-col gap-2" onSubmit={event => { event.preventDefault(); save(); }}>
    <p className="truncate font-mono text-xs text-muted-foreground" title={draft.path}>{draft.path}</p>
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      Lines {line("start", "First line")} to {line("end", "Last line")}
      <select aria-label="Version of the file" value={draft.side} disabled={patch === undefined} onChange={event => aim({ side: event.target.value as Side })} className={FIELD}>
        <option value="new">after the change</option>
        <option value="old">before the change</option>
      </select>
    </div>
    {draft.anchor
      ? <pre tabIndex={0} aria-label="Picked lines" className="max-h-14 shrink-0 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs focus-visible:outline-2 focus-visible:outline-ring">{draft.anchor.quote.join("\n")}</pre>
      : <p className="text-xs text-destructive">This diff does not show all of these lines.</p>}
    <textarea ref={text} aria-label="Your note" rows={3} value={draft.text}
      onChange={event => { const { value } = event.target; setRefused(""); update(prev => prev.draft ? { ...prev, draft: { ...prev.draft, text: value } } : prev); }}
      onKeyDown={event => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); } }}
      className="w-full resize-y rounded-md border bg-card px-2 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring max-md:text-base"/>
    {refused && <p role="alert" className="text-xs text-destructive">{refused}</p>}
    <div className="flex gap-2">
      <Button type="submit" size="sm" className={TOUCH}>Save note</Button>
      <Button type="button" variant="ghost" size="sm" className={TOUCH} onClick={() => close(book => book)}>Cancel</Button>
    </div>
  </form>;
}

function NoteRow({ note, view, busy, edit, remove }: { note: DiffNote; view?: string; busy: boolean; edit: () => void; remove: () => void }) {
  const anchor = anchorText(note);
  return <li className="flex flex-col gap-1 py-2">
    <p className="font-mono text-xs break-all">{anchor}{note.side === "old" && <span className="font-sans text-muted-foreground"> before the change</span>}</p>
    {note.turn?.id !== view && <p className="text-xs text-muted-foreground">Written on {note.turn ? "the turn that began " + new Date(note.turn.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "the whole branch"}.</p>}
    {note.moved && <>
      <p className="flex items-start gap-1.5 text-xs"><TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0"/>These lines moved or changed after you wrote this. It was about:</p>
      <pre className="max-h-24 overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs">{note.quote.join("\n")}</pre>
    </>}
    <p className="text-sm break-words whitespace-pre-wrap">{note.text}</p>
    <div className="flex gap-1">
      <Button type="button" variant="ghost" size="sm" className={TOUCH} disabled={busy} aria-label={"Edit the note on " + anchor} onClick={edit}>Edit</Button>
      <Button type="button" variant="ghost" size="sm" className={TOUCH} disabled={busy} aria-label={"Remove the note on " + anchor} onClick={remove}>Remove</Button>
    </div>
  </li>;
}

/** The open form, or the waiting notes and the button that sends them; stays at the panel's bottom edge while the diff scrolls. */
export function NotesTray({ notes, agent }: { notes: Notes; agent: NotesAgent }) {
  const { book: { notes: all, draft }, view, unsaved, update, edit } = notes;
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<"" | "sent" | "failed" | "draftHeld">("");
  const over = excess(notesMessage(all));
  const count = all.length === 1 ? "1 note" : all.length + " notes";
  async function send(sendAnyway: boolean) {
    setSending(true);
    const sent = await agent.send(notesMessage(all), sendAnyway);
    setSending(false);
    setResult(sent === true ? "sent" : sent || "failed");
    if (sent === true) update(prev => ({ ...prev, notes: prev.notes.filter(note => !all.some(item => item.id === note.id)) }));
  }
  return <>
    <p role="status" className={result === "sent" && !all.length ? "text-xs text-muted-foreground" : "sr-only"}>{result === "sent" && !all.length && `Notes sent to ${agent.name}.`}</p>
    {(draft || all.length > 0) && <section aria-label="Notes" className="sticky bottom-0 z-10 -mx-3 -mb-3 flex max-h-[60dvh] flex-col gap-2 overflow-y-auto border-t bg-card px-3 py-2 shadow-raised">
      {unsaved && <p role="alert" className="text-xs text-destructive">This browser refused to store your notes. A reload loses them.</p>}
      {!unsaved && <p className="text-xs text-muted-foreground">Notes stay in this browser until you send them.</p>}
      {draft ? <NoteForm draft={draft} notes={notes}/> : <>
        <details>
          <summary className="flex cursor-pointer items-center text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-11">{count}{all.some(note => note.moved) && ", some on lines that changed"}</summary>
          <ul className="max-h-[35dvh] divide-y overflow-y-auto">
            {all.map(note => <NoteRow key={note.id} note={note} view={view} busy={sending} edit={() => edit(note)} remove={() => update(prev => ({ ...prev, notes: prev.notes.filter(item => item.id !== note.id) }))}/>)}
          </ul>
        </details>
        {over > 0 && <p role="alert" className="text-xs text-destructive">The message is about {over} characters too long. Shorten or remove some notes.</p>}
        {result === "failed" && <p role="alert" className="text-xs text-destructive">The send failed, but the message may have arrived. Check the chat before you send again. Your notes are kept.</p>}
        {result === "draftHeld" && <p role="alert" className="text-xs">The agent’s terminal has an unsent draft. Your notes are kept.</p>}
        <Button type="button" className={TOUCH} disabled={sending || over > 0} onClick={() => void send(result === "draftHeld")}>
          <span className="truncate">{sending ? "Sending…" : `Send ${count} to ${agent.name}${result === "draftHeld" ? " anyway" : ""}`}</span></Button>
      </>}
    </section>}
  </>;
}
