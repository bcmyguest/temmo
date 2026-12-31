"use client";
// One diff for every review surface: a thread's Diff tab, a PR and a build review. A header sums the change; more than
// one file adds a jump list, a sticky rail where there is room and a closed panel where there is not.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DIFF_MAX_LINES } from "@/lib/tool-diff";
import { parseDiff, type DiffEntry } from "../../lib/diff-files";
import { NotedPatch, type Notes } from "./diff-notes";
import { Counts, PatchBody } from "./tool-diff";

export { parseDiff };
/** A file to review; `folded` marks one whose lines the server left out. */
export type ReviewFile = DiffEntry & { folded?: boolean };

const OPEN_FILES = 8;
// The view sits in a side panel, a card or a full page, so its own width picks the layout, not the window's.
const RAIL_MIN = 640;
const RAIL_WIDTH = 240;
const SPLIT_MIN = 768;
const HOLD_MS = 2000;
const KIND = { add: "added", update: "", delete: "deleted", rename: "renamed" } satisfies Record<DiffEntry["kind"], string>;

const keyOf = (file: ReviewFile) => file.kind + ":" + file.path;
const nameAt = (path: string) => path.lastIndexOf("/") + 1;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function Size({ file }: { file: ReviewFile }) {
  return file.binary ? <span className="shrink-0 text-muted-foreground">binary</span> : <Counts added={file.added} removed={file.removed}/>;
}

function Note({ children }: { children: ReactNode }) {
  return <div className="flex flex-col items-start gap-2 px-2.5 py-2 text-muted-foreground">{children}</div>;
}

function emptyNote(file: ReviewFile) {
  if (file.kind === "add") return "Empty file added.";
  if (file.kind === "delete") return "Empty file deleted.";
  if (file.kind === "rename") return "Renamed; its lines are the same.";
  return "Only the file's mode changed.";
}

export function FileBody({ file, split, url, notes }: { file: ReviewFile; split: boolean; url?: string; notes?: Notes }) {
  const [anyway, setAnyway] = useState(false);
  const changed = file.added + file.removed;
  if (file.binary) return <Note><p>Binary file changed.</p></Note>;
  if (file.folded || file.patch === undefined) return <Note>
    <p>Large file: {changed} changed lines, over the {DIFF_MAX_LINES} this page loads per file.</p>
    {url && <a href={url} target="_blank" rel="noreferrer noopener" className="text-foreground underline max-md:py-3">Read it on the pull request</a>}
  </Note>;
  if (!changed) return <Note><p>{emptyNote(file)}</p></Note>;
  if (changed > DIFF_MAX_LINES && !anyway) return <Note>
    <p>Large file: {changed} changed lines, folded to keep the page fast.</p>
    <Button type="button" variant="outline" size="sm" className="max-md:min-h-11" onClick={() => setAnyway(true)}>Show anyway</Button>
  </Note>;
  if (notes) return <NotedPatch path={file.path} patch={file.patch} split={split} notes={notes}/>;
  return <PatchBody patch={file.patch} split={split}/>;
}

export function FileCard({ file, open, setOpen, split, url, notes }: {
  file: ReviewFile; open: boolean; setOpen: (open: boolean) => void; split: boolean; url?: string; notes?: Notes;
}) {
  const cut = nameAt(file.path);
  return <details data-diff-file={file.path} open={open} onToggle={event => { if (event.currentTarget.open !== open) setOpen(!open); }}
    className="group min-w-0 scroll-mt-2 overflow-hidden rounded-md border bg-card text-xs">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 group-open:border-b max-md:min-h-11 [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"/>
      <span className="flex min-w-0 flex-1 font-mono" title={file.path}>
        <span className="min-w-0 truncate text-muted-foreground">{file.path.slice(0, cut)}</span>
        <span className="max-w-full shrink-0 truncate">{file.path.slice(cut)}</span>
      </span>
      {KIND[file.kind] && <span className="shrink-0 text-muted-foreground">{KIND[file.kind]}</span>}
      <Size file={file}/>
    </summary>
    {open && <>
      {file.from && <p className="border-b px-2.5 py-1 break-all text-muted-foreground">from <span className="font-mono">{file.from}</span></p>}
      <FileBody file={file} split={split} url={url} notes={notes}/>
    </>}
  </details>;
}

function JumpList({ files, jump }: { files: ReviewFile[]; jump: (index: number) => void }) {
  return <ul className="flex flex-col">{files.map((file, index) => {
    const cut = nameAt(file.path);
    return <li key={keyOf(file)}>
      <button type="button" title={file.path} onClick={() => jump(index)}
        className="flex w-full min-w-0 flex-col rounded-sm px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11 max-md:justify-center">
        <span className="flex w-full min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-mono">{file.path.slice(cut)}</span>
          <Size file={file}/>
        </span>
        {cut > 0 && <span className="w-full truncate font-mono text-muted-foreground">{file.path.slice(0, cut - 1)}</span>}
      </button>
    </li>;
  })}</ul>;
}

/** The files of one diff; notes lets the operator write on their lines. children continue the header's "N files changed"; url is where a file the server folded can be read. */
export function DiffReview({ files, url, notes, children }: { files: ReviewFile[]; url?: string; notes?: Notes; children?: ReactNode }) {
  const { ref, width } = useWidth();
  const [listed, setListed] = useState(false);
  // Files the operator opened or closed; the rest follow OPEN_FILES.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  // The card to bring up, set anew on each jump so the same file can be picked twice.
  const [target, setTarget] = useState<{ index: number } | null>(null);
  const many = files.length > 1;
  const rail = many && width >= RAIL_MIN;
  const split = width - (rail ? RAIL_WIDTH : 0) >= SPLIT_MIN;
  const toggle = (file: ReviewFile, open: boolean) => setToggled(prev => ({ ...prev, [keyOf(file)]: open }));
  // Bodies change height while the highlighter loads, so the card is held in place until they settle or the operator moves.
  useEffect(() => {
    const root = ref.current;
    const card = target && root?.querySelectorAll("[data-diff-file]")[target.index];
    if (!root || !card) return;
    const hold = () => card.scrollIntoView({ block: "start" });
    hold();
    card.querySelector("summary")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(hold);
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown"];
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const input of inputs) window.removeEventListener(input, stop);
    };
    const timer = setTimeout(stop, HOLD_MS);
    observer.observe(root);
    for (const input of inputs) window.addEventListener(input, stop, { passive: true });
    return stop;
  }, [target, ref]);
  function jump(index: number) {
    toggle(files[index], true);
    setListed(false);
    setTarget({ index });
  }
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return <div ref={ref} data-diff-review className="flex min-w-0 flex-col gap-2">
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      <p className="min-w-0 break-words"><span className="font-medium text-foreground">{files.length} file{many ? "s" : ""} changed</span>{children}</p>
      <Counts added={added} removed={removed}/>
    </div>
    {many && !rail && <details open={listed} onToggle={event => setListed(event.currentTarget.open)} className="group/jump min-w-0 rounded-md border bg-card text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/jump:rotate-90 motion-reduce:transition-none"/>
        Jump to file
      </summary>
      <nav aria-label="Changed files" className="max-h-[50dvh] overflow-y-auto border-t p-1"><JumpList files={files} jump={jump}/></nav>
    </details>}
    <div className="flex min-w-0 items-start">
      {rail && <nav aria-label="Changed files" style={{ width: RAIL_WIDTH }}
        className="sticky top-0 max-h-[calc(100dvh-8rem)] shrink-0 overflow-y-auto pr-2 text-xs"><JumpList files={files} jump={jump}/></nav>}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {files.map(file => <FileCard key={keyOf(file)} file={file} open={toggled[keyOf(file)] ?? files.length <= OPEN_FILES}
          setOpen={open => toggle(file, open)} split={split} url={url} notes={notes}/>)}
      </div>
    </div>
  </div>;
}
