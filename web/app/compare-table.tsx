"use client";
// The Compare tab's one table: a column per attempt, a row per thing compared.
import type { ReactNode } from "react";
import { shortOf, type AttemptView, type AttemptWork } from "@/lib/compare";
import { HarnessMark } from "./agent-mark";

type Item = { attempt: AttemptView; work?: AttemptWork };
export type CompareRow = {
  /** Set when two rows could share a label. */ id?: string; label: string; mono?: boolean; note?: ReactNode; cell: (item: Item) => ReactNode;
  /** Full-width content under the cells: the same for the row, or one per attempt. */ under?: ReactNode; underOf?: (item: Item) => ReactNode;
};

export const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;

export function CompareTable({ compared, rows }: { compared: Item[]; rows: CompareRow[] }) {
  return <div className="-mx-3 overflow-hidden border-y">
    <table className="w-full table-fixed text-left text-sm">
      <thead className="border-b"><tr>{compared.map(({ attempt }) => <th key={attempt.n} scope="col" title={attempt.short && attempt.name} data-column={attempt.n} className="px-3 py-2.5 align-top font-semibold wrap-anywhere">
        <span className="flex min-w-0 items-center gap-1.5"><HarnessMark peer={attempt.harness}/><span className="min-w-0">{shortOf(attempt)}</span></span></th>)}</tr></thead>
      {rows.map(row => <tbody key={row.id ?? row.label} data-row={row.id ?? row.label} className="border-b last:border-b-0">
        <tr><th scope="rowgroup" colSpan={compared.length} className="px-3 pt-2.5 text-xs font-normal text-muted-foreground wrap-anywhere"><span className={row.mono ? "font-mono" : undefined}>{row.label}</span>{row.note}</th></tr>
        <tr>{compared.map(item => <td key={item.attempt.n} data-cell={item.attempt.n} className="px-3 pt-1 pb-2.5 align-top wrap-anywhere">{row.cell(item)}</td>)}</tr>
        {row.under && <tr><td colSpan={compared.length} className="px-3 pb-2">{row.under}</td></tr>}
        {row.underOf && compared.map(item => [item.attempt.n, row.underOf?.(item)] as const).filter(([, shown]) => shown).map(([n, shown]) => <tr key={n}><td colSpan={compared.length} className="px-3 pb-3">{shown}</td></tr>)}
      </tbody>)}
    </table>
  </div>;
}

/** Files, lines and new tests, as git counts them. */
export function SizeCell({ attempt, work }: Item) {
  if (!work) return <span className="text-muted-foreground">Reading…</span>;
  if (work.error) return <span className="text-destructive">{work.error}</span>;
  return <>
    <span className="block">{work.files.length ? count(work.files.length, "file") + ", " + count(work.added + work.removed, "line") : "Changed nothing"}</span>
    <span className="block text-muted-foreground">{work.newTests ? count(work.newTests, "new test") : "No new tests"}</span>
    {attempt.unsaved && <span className="block text-destructive">Its last edits were not saved: {attempt.unsaved}</span>}
  </>;
}
