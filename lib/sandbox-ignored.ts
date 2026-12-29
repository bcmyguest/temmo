// The gitignored files of a sandbox's work copies: a landing carries commits and tracked content only, so a close names them.
import { TOOLS, WORK } from "./sandbox.ts";
import type { Run } from "./sandbox.ts";
import { isAllowedIgnored } from "./prune.ts";

type Exec = (name: string, command: string[]) => Promise<Run>;
export type IgnoredCopy = { name: string; files: string[] };

const FILES_LISTED = 5;
const NAME_MAX = 200;
const TEXT_MAX = 2000;

// Per git copy: "c" (a Cargo project) or "-" and its name, its ignored paths, then an empty field; each field ends in NUL.
const LIST = String.raw`export GIT_EXEC_PATH="$2" LD_LIBRARY_PATH="$3"; [ -d "$1" ] || exit 0
for d in "$1"/* "$1"/.[!.]* "$1"/..?*; do
  [ -e "$d/.git" ] || continue
  if [ -f "$d/Cargo.toml" ]; then k=c; else k=-; fi
  printf '%s%s\0' "$k" "${"$"}{d##*/}"
  "$4" -C "$d" ls-files --others --ignored --exclude-standard --directory --no-empty-directory -z 2>/dev/null
  printf '\0'
done`;

/** The ignored files a rebuild does not recreate, per work copy; null when they could not be listed. */
export async function ignoredFiles(exec: Exec, sandbox: string): Promise<IgnoredCopy[] | null> {
  const out = await exec(sandbox, ["sh", "-c", LIST, "sh", WORK, `${TOOLS}/git-core`, `${TOOLS}/lib`, `${TOOLS}/git-core/git`]).catch(() => null);
  if (!out || out.code !== 0) return null;
  const fields = out.stdout.split("\0");
  if (fields.pop() !== "") return null;
  const copies: IgnoredCopy[] = [];
  for (let at = 0; at < fields.length;) {
    const head = fields[at++];
    const files: string[] = [];
    while (at < fields.length && fields[at]) files.push(fields[at++]);
    at++;
    const left = files.filter((file) => !isAllowedIgnored(file, { cargo: head[0] === "c" }));
    if (left.length) copies.push({ name: head.slice(1), files: left });
  }
  return copies;
}

// Names chosen inside the sandbox reach every agent's inbox, so each is quoted and cut.
const quoted = (name: string) => JSON.stringify(name.length > NAME_MAX ? `${name.slice(0, NAME_MAX)}…` : name);

/** One copy's ignored files as text: its path and up to FILES_LISTED of them. */
export function ignoredText({ name, files }: IgnoredCopy): string {
  const more = files.length > FILES_LISTED ? `, and ${files.length - FILES_LISTED} more` : "";
  return `${WORK}/${quoted(name)}: ${files.slice(0, FILES_LISTED).map(quoted).join(", ")}${more}`.slice(0, TEXT_MAX);
}
