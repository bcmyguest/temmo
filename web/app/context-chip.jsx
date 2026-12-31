"use client";
// The session header's Context chip and its sheet: the tokens in context, the files loaded and the files read.
import { useRef } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { contextDetail, contextMeter, filesRead } from "@/lib/context-view";

export function ContextChip({ context, rows, open, setOpen }) {
  const meter = contextMeter(context);
  const detail = contextDetail(context);
  const loaded = context.files || [];
  const read = filesRead(rows);
  const tone = meter.level === "full" ? "border-destructive text-destructive" : meter.level === "warn" ? "text-foreground" : "text-muted-foreground";
  const warning = meter.level === "full" ? " · full" : meter.level === "warn" ? " · near full" : "";
  const chip = useRef(null);
  // The chip can be hidden when the menu opened the sheet, so focus goes back to the menu button then.
  const refocus = event => {
    event.preventDefault();
    (chip.current?.offsetParent ? chip.current : chip.current?.closest("header")?.querySelector("[aria-label^='Session actions']"))?.focus();
  };
  // A sheet fits any phone width; a popover anchored to the chip ran off the left edge at 390px.
  return <>
    <button ref={chip} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
      className={cn("flex items-center gap-1 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs", tone)}>
      Context{meter.text && " " + meter.text}{warning}</button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side="bottom" className="max-h-[80vh] overflow-y-auto break-words p-0" onCloseAutoFocus={refocus}>
        <div className="flex flex-col gap-3 px-4 pb-6 pt-4 text-xs">
          <SheetTitle className="text-base">Context</SheetTitle>
          <SheetDescription className="text-xs">{detail.usage}{detail.model && <span className="block">{detail.model}</span>}</SheetDescription>
          <p className="font-medium">Files in context</p>
          {loaded.length ? <ul className="flex flex-col gap-1.5">{loaded.map(entry => <li key={entry.path} className="min-w-0 break-all font-mono" title={entry.path}>{entry.path}
            <span className="block text-muted-foreground">{entry.memory} · {entry.load.replace(/_/g, " ")}</span></li>)}</ul>
            : <p className="text-muted-foreground">None recorded. Claude reports them through its InstructionsLoaded hook.</p>}
          {/* Shown only once activity rows have loaded; before that, no reads are known, so the section stays out. */}
          {rows.length > 0 && <>
            <p className="font-medium">Files read</p>
            {read.length ? <ul className="flex flex-col gap-1.5">{read.map(entry => <li key={entry.path} className="min-w-0 break-all font-mono" title={entry.path}>{entry.path}
              <span className="text-muted-foreground"> · {entry.count}×</span></li>)}</ul>
              : <p className="text-muted-foreground">No file reads in the loaded activity.</p>}
          </>}
        </div>
      </SheetContent>
    </Sheet>
  </>;
}
