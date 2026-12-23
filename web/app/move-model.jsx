import { useState } from "react";
import { Button } from "@/components/ui/button";
import { switchChoices } from "@/lib/pattern-view";

// The modes in which Codex on the host keeps commands inside the workspace; no other harness has that limit there.
const CODEX_SANDBOXED = ["accept-edits", "auto"];

/** Picks the harness:model a thread moves to; `from` is the one it runs on now, `mode` its runner mode and place. */
export function MoveModel({ from, mode, models, busy, move, close }) {
  const choices = switchChoices(models, from);
  const [picked, setPicked] = useState("");
  const pick = choices.includes(picked) ? picked : "";
  const boxed = from.split(":")[0] === "codex" && mode?.place !== "openshell" && CODEX_SANDBOXED.includes(mode?.current);
  const target = pick.split(":")[0];
  const none = Object.keys(models).length ? "No other model is available in this project." : "Models are still loading.";
  return <form data-move-model aria-label="Move to another model" className="mx-auto mt-2 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm"
    onSubmit={event => { event.preventDefault(); if (pick) move(pick); }} onKeyDown={event => { if (event.key === "Escape") close(); }}>
    <p className="w-full" id="move-model-help">{choices.length
      ? `Moves this thread off ${from}. The new session starts in the same folder with the brief and the transcript; a turn that stalled is cut.`
      : none}</p>
    {choices.length > 0 && <>
      <select autoFocus aria-label="Model to move to" aria-describedby="move-model-help" className="min-h-11 min-w-0 flex-1 basis-52 rounded-md border bg-background px-2 text-base sm:min-h-8 sm:text-sm" value={pick} disabled={busy} onChange={event => setPicked(event.target.value)}>
        <option value="" disabled>Choose a model</option>
        {choices.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
      {boxed && pick && target !== "codex" && <p role="status" className="w-full" data-move-unboxed>Codex kept the commands of this thread inside its folder. {target} in {mode.current} mode does not: they can write anywhere your account can.</p>}
      <Button type="submit" size="sm" className="min-h-11 sm:min-h-8" disabled={busy || !pick}>{busy ? "Moving…" : "Move thread"}</Button>
    </>}
    <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-8" disabled={busy} onClick={close}>Cancel</Button>
  </form>;
}
