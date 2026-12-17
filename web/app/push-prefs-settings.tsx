// The Settings sheet's push switches: which push types go out and whether this project's pushes are muted. The bell
// menu carries the same switches; both write one change through notify-prefs (lib/notify-prefs.ts).
import type { ChangeEvent } from "react";

/** The stored switches: types that are off, and projects that are muted. */
export type PushPrefs = { off: string[]; muted: string[] };
/** One change: {type, on} turns a push type on or off; {project, mute} mutes or unmutes a project. */
export type PushPrefChange = { type: string; on: boolean } | { project: string; mute: boolean };

/** Push types with an emitter. Run failed, PR merged and agent finished have none yet (task push-emitters-run-failed-pr-merged). */
export const PUSH_TYPES: [string, string][] = [["decision", "Decisions needed (approvals, choices, questions)"], ["message", "Messages to you"]];

const ROW = "flex min-h-9 min-w-0 items-center gap-3 text-sm max-md:min-h-11";
const BOX = "size-4 shrink-0 accent-current max-md:size-5";

/** The push switches and the project mute, as labelled checkboxes; each is a native control, so the keyboard toggles it. */
export function PushPrefsSettings({ prefs, project, setPref }: {
  prefs?: PushPrefs; project?: string; setPref?: (change: PushPrefChange) => void;
}) {
  if (!prefs) return <p className="px-4 pb-6 text-sm text-muted-foreground">Loading notification settings…</p>;
  return <section aria-label="Push notifications" className="flex flex-col gap-2 px-4 pb-6">
    <h3 className="text-sm font-medium">Push notifications</h3>
    <ul className="flex flex-col">
      {PUSH_TYPES.map(([type, text]) => <li key={type}>
        <label className={ROW}>
          <input type="checkbox" className={BOX} checked={!prefs.off.includes(type)}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setPref?.({ type, on: event.target.checked })}/>
          <span className="min-w-0 break-words">{text}</span>
        </label>
      </li>)}
      {project && <li>
        <label className={ROW}>
          <input type="checkbox" className={BOX} checked={prefs.muted.includes(project)}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setPref?.({ project, mute: event.target.checked })}/>
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">Mute pushes from {project}</span>
        </label>
      </li>}
    </ul>
    <p className="break-words text-xs text-muted-foreground">Chats in a muted project keep updating; only its pushes stop.</p>
  </section>;
}
