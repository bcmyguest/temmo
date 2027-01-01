"use client";
// The sidebar's two thread dialogs: rename one thread, and confirm archiving the inactive ones.
import type { FormEvent } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { cn } from "@/lib/utils";
import type { ThreadRow } from "@/lib/thread-groups";
import type { ThreadAction } from "./thread-sidebar";

export const DIALOG = "fixed inset-0 m-auto h-fit w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";
export const BUTTON = "inline-flex min-h-9 items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 max-md:min-h-11";
export const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";

/** The rename form for one thread; a rename stops the agent from renaming it. */
export function RenameDialog({ thread, close, act }: { thread: ThreadRow | null; close: () => void; act?: ThreadAction }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("title") || "").trim();
    if (thread && act && title) act("rename", thread.id, { title }, "Renamed");
    close();
  };
  return <Dialog open={Boolean(thread)} onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className={DIALOG}>
      <DialogTitle className="text-lg font-bold">Rename thread</DialogTitle>
      <DialogDescription className="mt-1 text-muted-foreground">The agent stops renaming it after this.</DialogDescription>
      <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
        <Field className="flex flex-col gap-1">
          <FieldLabel className="text-xs text-muted-foreground">Title</FieldLabel>
          <Input name="title" required maxLength={200} defaultValue={thread?.title || ""} key={thread?.id}
            className="min-h-9 rounded-md border bg-background px-2 text-sm max-md:min-h-11"/>
        </Field>
        <div className="flex justify-end gap-2">
          <DialogClose className={BUTTON}>Cancel</DialogClose>
          <button type="submit" className={cn(BUTTON, SOLID)}>Rename</button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Asks before Archive inactive archives every thread it found. */
export function ArchiveInactiveDialog({ ids, close, archive }: { ids: string[]; close: () => void; archive?: (ids: string[]) => void }) {
  const count = ids.length;
  return <AlertDialog open={count > 0} onOpenChange={(open, details) => {
    if (open) return;
    if ((details as { returnValue?: string } | undefined)?.returnValue === "confirm" && archive) archive(ids);
    close();
  }}>
    <AlertDialogContent className={DIALOG}>
      <AlertDialogTitle className="text-lg font-bold">Archive {count} inactive {count === 1 ? "thread" : "threads"}?</AlertDialogTitle>
      <AlertDialogDescription className="mt-1 text-muted-foreground">
        Each has had no update for 24 hours and no session online. They move to the Archived group; Unarchive brings one back. Pinned threads, failed threads and threads with an open question stay.
      </AlertDialogDescription>
      <div className="mt-4 flex justify-end gap-2">
        <AlertDialogClose className={BUTTON}>Cancel</AlertDialogClose>
        <AlertDialogClose value="confirm" className={cn(BUTTON, SOLID)}>Archive {count}</AlertDialogClose>
      </div>
    </AlertDialogContent>
  </AlertDialog>;
}
