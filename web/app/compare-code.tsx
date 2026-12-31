"use client";
// The Code tab: files more than one attempt changed, each version under the other, then the files only one of them touched.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { AttemptView, AttemptWork, WorkFile } from "@/lib/compare";
import { HarnessMark } from "./agent-mark";
import { FileBody, FileCard } from "./diff-review";
import { Counts } from "./tool-diff";

const ALONE_SHOWN = 3;

type Item = { attempt: AttemptView; work?: AttemptWork };
type Version = { attempt: AttemptView; file: WorkFile };

/** The changed files, those of several attempts apart from those of one. */
function splitFiles(compared: Item[]) {
  const byPath = new Map<string, Version[]>();
  for (const { attempt, work } of compared) for (const file of work?.files ?? []) byPath.set(file.path, [...(byPath.get(file.path) ?? []), { attempt, file }]);
  const shared = [...byPath].filter(([, versions]) => versions.length > 1).map(([path, versions]) => ({ path, versions }));
  return { shared, alone: compared.map(({ attempt, work }) => ({ attempt, files: (work?.files ?? []).filter(file => byPath.get(file.path)?.length === 1) })).filter(item => item.files.length) };
}

export function CompareCode({ compared }: { compared: Item[] }) {
  if (compared.some(({ work }) => !work)) return <p role="status" className="py-12 text-center text-sm text-muted-foreground">Reading the changes…</p>;
  const { shared, alone } = splitFiles(compared);
  const failed = compared.filter(({ work }) => work?.error);
  return <>
    {failed.map(({ attempt, work }) => <p key={attempt.n} className="text-sm text-destructive">{attempt.name}: {work?.error}</p>)}
    {!shared.length && !alone.length && !failed.length && <p className="py-12 text-center text-sm text-muted-foreground">No agent changed a file.</p>}
    {shared.length > 0 && <section aria-label="Changed by several" className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{compared.length === 2 ? "Changed by both" : "Changed by more than one"}</h2>
      {shared.map(({ path, versions }) => <article key={path} data-shared-file={path} className="min-w-0 overflow-hidden rounded-md border bg-card text-xs">
        <h3 className="border-b px-2.5 py-2 font-mono font-medium break-all">{path}</h3>
        {versions.map(({ attempt, file }) => <div key={attempt.n} data-version={attempt.n} className="min-w-0 border-b last:border-b-0">
          <p className="flex items-center gap-1.5 bg-muted/50 px-2.5 py-1.5 font-medium"><HarnessMark peer={attempt.harness}/><span className="min-w-0 flex-1 truncate">{attempt.name}</span><Counts added={file.added} removed={file.removed}/></p>
          <FileBody file={file} split={false}/>
        </div>)}
      </article>)}
    </section>}
    {alone.map(item => <Alone key={item.attempt.n} {...item}/>)}
  </>;
}

function Alone({ attempt, files }: { attempt: AttemptView; files: WorkFile[] }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string[]>([]);
  const left = files.length - ALONE_SHOWN;
  return <section aria-label={"Only " + attempt.name} className="flex flex-col gap-2">
    <h2 className="flex items-center gap-1.5 text-sm font-semibold"><HarnessMark peer={attempt.harness}/>Only {attempt.name}</h2>
    {(all ? files : files.slice(0, ALONE_SHOWN)).map(file => <FileCard key={file.path} file={file} split={false} open={open.includes(file.path)}
      setOpen={next => setOpen(next ? [...open, file.path] : open.filter(path => path !== file.path))}/>)}
    {left > 0 && !all && <Button type="button" variant="ghost" size="sm" className="self-start max-md:min-h-11" onClick={() => setAll(true)}>Show {left} more</Button>}
  </section>;
}
