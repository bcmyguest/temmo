import { useState } from "react";
import { GitBranchPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ago } from "@/lib/age";
import { goPhone } from "@/lib/phone-history";
import { selectionHash } from "@/lib/selection";
import { peerOf } from "./chat-shared";
import { ask } from "./setting-switch";

type SavedWork = { text?: string; at?: number; failed?: string };
export type SavedAgent = { id: string; savedWork?: SavedWork };
type Started = { session?: string; detail?: string };

const WIDE = "(min-width: 768px)";

function savedLine({ text, at, failed }: SavedWork, now: number): string {
  const kept = text ? `Saved on this computer: ${text}${at ? `, ${ago(at, now)}` : ""}.` : at ? "The sandbox had no changes to save." : "Nothing of this sandbox is saved yet.";
  return failed ? `${kept} The last save failed (${failed}), so later edits may be missing.` : kept;
}

/** A failed or silent sandboxed session's saved work, and Continue, which opens a new session from it. */
export function SavedWorkNotice({ agent, project, now }: { agent?: SavedAgent | false; project: string; now: number }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  if (!agent || !agent.savedWork) return null;
  const { id, savedWork } = agent;
  const start = async () => {
    const from = location.hash;
    setBusy(true);
    setSaid("");
    const answer = await ask<Started>("/api/continue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, target: id }) });
    setBusy(false);
    if (!answer.ok) return setSaid(`Not continued: ${answer.error}`);
    const { session, detail } = answer.body;
    if (!session) return setSaid(`Queued${detail ? `: ${detail}` : ""}`);
    // The reader may have opened another page while the sandbox was made.
    if (location.hash !== from) return;
    const next = selectionHash({ project, level: "session", harness: peerOf(session), session });
    if (window.matchMedia(WIDE).matches) location.hash = next; else goPhone(next);
  };
  return <section aria-label="Saved work" data-saved-work={id} className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
    <div className="min-w-0 flex-1 basis-60 break-words">
      <p>{savedLine(savedWork, now)}</p>
      <p role="status" className="text-muted-foreground">{busy ? "Starting a new session. This can take a few minutes." : said || "Continue starts a new session from it. This session and its sandbox stay."}</p>
    </div>
    <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" disabled={busy} onClick={start}><GitBranchPlus/>Continue in a new session</Button>
  </section>;
}
