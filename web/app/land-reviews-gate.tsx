"use client";
import { useState } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { cn } from "@/lib/utils";
import { LandReviews } from "./land-reviews";

// The dialog styles the sidebar's archive dialog uses.
const DIALOG = "m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";
const BUTTON = "inline-flex min-h-9 items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 max-md:min-h-11";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";

export type LandQueueItem = { project: string; id: string; title?: string };

/** The bulk land button with a confirm: it names every review the land run will open, and Cancel opens none. */
export function LandReviewsGate({ landing, queue, disabled, onLand }: {
  landing: unknown; queue: LandQueueItem[]; disabled?: boolean; onLand: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const count = queue.length;
  return <>
    <LandReviews landing={landing} disabled={disabled} onLand={() => setAsking(true)}/>
    <AlertDialog open={asking} onOpenChange={(open, details) => {
      if (!open) {
        if ((details as { returnValue?: string } | undefined)?.returnValue === "confirm") onLand();
        setAsking(false);
      }
    }}>
      <AlertDialogContent className={DIALOG}>
        <AlertDialogTitle className="text-base font-semibold">
          {count ? `Open ${count} ${count === 1 ? "PR" : "PRs"} for green reviews?` : "No reviews to open"}
        </AlertDialogTitle>
        <AlertDialogDescription className="mt-1 text-muted-foreground">
          {count ? "A PR opens for each review below, in this order. Nothing is merged, and each review stays in Review until you decide it." : "No review has a merge-when-green answer."}
        </AlertDialogDescription>
        {count > 0 && <ol className="mt-3 flex max-h-60 list-decimal flex-col gap-1 overflow-y-auto pl-5 break-words">
          {queue.map(item => <li key={item.project + "/" + item.id}>{item.project}/{item.id}{item.title && item.title !== item.id ? ` · ${item.title}` : ""}</li>)}
        </ol>}
        <div className="mt-4 flex justify-end gap-2">
          <AlertDialogClose className={BUTTON}>Cancel</AlertDialogClose>
          {count > 0 && <AlertDialogClose value="confirm" className={cn(BUTTON, SOLID)}>Open {count} {count === 1 ? "PR" : "PRs"}</AlertDialogClose>}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
