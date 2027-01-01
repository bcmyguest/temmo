import { useState } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { cn } from "@/lib/utils";
import { BUTTON, DIALOG, SOLID } from "./thread-dialogs";

type Node = { id: string; project: string };
type Question = { title: string; text: string; button: string };
type Attempt = (sent: { path: string; payload: Record<string, unknown>; fallback: string }) => Promise<{ ok: boolean; result?: { confirm?: Question } }>;

/** Disposes a session; the server asks first when ending it can delete something (web/server/dispose.ts). */
export function useDispose(attempt: Attempt) {
  const [asked, setAsked] = useState<{ node: Node; question: Question } | null>(null);
  const dispose = async (node: Node, confirmed = false) => {
    const { result } = await attempt({ path: "dispose", payload: { project: node.project, target: node.id, ...(confirmed ? { confirmed } : {}) }, fallback: "Disposed" });
    if (result?.confirm) setAsked({ node, question: result.confirm });
  };
  const dialog = <AlertDialog open={Boolean(asked)} onOpenChange={(open, details) => {
    if (open) return;
    if ((details as { returnValue?: string } | undefined)?.returnValue === "confirm" && asked) void dispose(asked.node, true);
    setAsked(null);
  }}>
    {asked && <AlertDialogContent className={DIALOG}>
      <AlertDialogTitle className="text-lg font-bold">{asked.question.title}</AlertDialogTitle>
      <AlertDialogDescription className="mt-1 break-words text-muted-foreground">{asked.question.text}</AlertDialogDescription>
      <div className="mt-4 flex justify-end gap-2">
        <AlertDialogClose className={BUTTON}>Cancel</AlertDialogClose>
        <AlertDialogClose value="confirm" className={cn(BUTTON, SOLID)}>{asked.question.button}</AlertDialogClose>
      </div>
    </AlertDialogContent>}
  </AlertDialog>;
  return { dispose, dialog };
}
