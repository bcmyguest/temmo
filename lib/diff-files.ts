// Splits git's unified diff text into one entry per file. The PR flow runs it on the server, the diff views in the browser.
export type DiffKind = "add" | "update" | "delete" | "rename";
export type DiffEntry = { path: string; from?: string; kind: DiffKind; binary: boolean; added: number; removed: number; patch?: string };

const ESCAPES = new Map([["a", 7], ["b", 8], ["t", 9], ["n", 10], ["v", 11], ["f", 12], ["r", 13]]);

// Git quotes a name holding control or non-ASCII bytes C-style: "caf\303\251.txt".
function unquote(name: string): string {
  if (!name.startsWith("\"") || !name.endsWith("\"")) return name;
  const bytes: number[] = [];
  for (const [token, octal, letter] of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/g)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else if (letter) bytes.push(ESCAPES.get(letter) ?? letter.charCodeAt(0));
    else bytes.push(...new TextEncoder().encode(token));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// A ---/+++ name: git ends one that holds a space with a tab. "" for /dev/null.
function headerName(line: string | undefined): string {
  const name = unquote((line ?? "").slice(4).replace(/\t$/, ""));
  return name === "/dev/null" ? "" : name.replace(/^[ab]\//, "");
}

// The name in "diff --git a/<name> b/<name>", for a file with no ---/+++ or rename lines, so both sides are the same.
function gitLineName(line: string): string {
  const names = line.slice("diff --git ".length);
  return unquote(names.slice((names.length + 1) / 2)).replace(/^b\//, "");
}

function parseSection(section: string): DiffEntry & { patch: string } {
  const lines = section.split("\n");
  // Hunks follow the +++ line; a binary, mode-only or empty file has none.
  const headed = lines.findIndex(line => line.startsWith("+++ ")) + 1;
  const head = headed ? lines.slice(0, headed) : lines;
  const body = headed ? lines.slice(headed) : [];
  const find = (prefix: string) => head.find(line => line.startsWith(prefix));
  const renamed = find("rename to ");
  const from = renamed ? unquote(find("rename from ")?.slice("rename from ".length) ?? "") : "";
  const path = renamed ? unquote(renamed.slice("rename to ".length)) : headerName(find("+++ ")) || headerName(find("--- ")) || gitLineName(lines[0]);
  const kind = renamed ? "rename" : find("new file mode ") ? "add" : find("deleted file mode ") ? "delete" : "update";
  return {
    path, ...(from ? { from } : {}), kind,
    binary: head.some(line => line === "GIT binary patch" || /^Binary files .* differ$/.test(line)),
    added: body.filter(line => line.startsWith("+")).length,
    removed: body.filter(line => line.startsWith("-")).length,
    patch: section,
  };
}

/** One entry per `diff --git` section, in the diff's order, each with its own patch text. */
export function parseDiff(text: string) {
  return text.split(/^(?=diff --git )/m).filter(section => section.startsWith("diff --git ")).map(parseSection);
}
