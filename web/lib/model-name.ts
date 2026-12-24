// A model id as the chat header says it: "Opus 5.6" for claude-opus-5-6, any other id without its provider.
const CLAUDE = /^(?:claude-)?(fable|opus|sonnet|haiku)-(\d{1,2})(?:[-.](\d{1,2}))?(?=$|[-[])/;

export function modelName(id = ""): string {
  const name = id.slice(id.lastIndexOf("/") + 1), claude = CLAUDE.exec(name);
  if (!claude) return name;
  const [, family, major, minor] = claude;
  return family[0].toUpperCase() + family.slice(1) + " " + major + (minor ? "." + minor : "");
}
