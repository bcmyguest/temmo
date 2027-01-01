import { Button } from "@/components/ui/button";
import { CommandLine } from "./command-line";

// What a person types to start each agent; Cursor's command is agent.
const COMMANDS = { claude: "claude", codex: "codex", cursor: "agent", opencode: "opencode", pi: "pi" };
const known = (harness: string): harness is keyof typeof COMMANDS => Object.hasOwn(COMMANDS, harness);

/** Shown while Temmo has no project: a session in any git repo adds that repo (lib/config.ts auto-projects). */
export function FirstProject({ startable, openRepo }: { startable?: string[]; openRepo?: () => void }) {
  const command = COMMANDS[startable?.find(known) ?? "claude"];
  return <section aria-labelledby="first-project" className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
    <h2 id="first-project" className="text-lg font-semibold">No project yet</h2>
    <p>Temmo shows the git repos your agents work in. On the computer that runs Temmo, open a terminal in a git repo, start your agent and send it a message:</p>
    <CommandLine text={command}/>
    <p className="text-muted-foreground">The repo then shows up here within 10 seconds. Claude Code, Codex, Cursor, OpenCode and pi all work.</p>
    {openRepo && <Button type="button" variant="outline" className="min-h-11 self-start sm:min-h-9" onClick={openRepo}>Open a repo from here instead</Button>}
  </section>;
}
