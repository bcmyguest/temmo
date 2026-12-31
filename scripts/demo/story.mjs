/**
 * The demo's invented data: a recipe app, one task, and the change each agent makes. The code is real: the app diffs
 * it and runs CHECKS on it, and every line of REVIEW is true of it.
 */
export const PROJECT = "recipe-box";
export const TASK = "Add search to the recipe list. Find recipes by name or ingredient.";
export const ASK_PR = "Looks good. Open the pull request.";
export const PR_URL = "https://github.com/example/recipe-box/pull/42";
/** What the operator types into each running version. */
export const TYPO = "tomatoe";
export const PREVIEW = "The recipe list with search";
export const CHECKS = ["npm test", "npm run lint"];
export const MODELS = { claude: ["opus", "sonnet"], codex: ["gpt-5"] };

// The recipe page before the task, and with the search box each agent adds.
function html(placeholder) {
  return `<!doctype html>
<html lang="en">
<meta name="viewport" content="width=device-width">
<title>Recipe box</title>
<style>
  body { margin: 0; padding: 32px 20px; font: 20px/1.4 system-ui, sans-serif; color: #2b1d14; background: #fff8ee; }
  h1 { margin: 0 0 20px; font-size: 34px; }
  input { box-sizing: border-box; width: 100%; padding: 14px 16px; font: inherit; font-size: 24px; border: 2px solid #c8553d; border-radius: 12px; }
  ul { margin: 20px 0; padding: 0; list-style: none; }
  li { margin-bottom: 12px; padding: 16px; border-radius: 12px; background: #fff; box-shadow: 0 1px 4px #0002; }
  b { display: block; font-size: 24px; }
</style>
<h1>Recipe box</h1>
${placeholder ? `<input type="search" aria-label="Search recipes" placeholder="${placeholder}">\n` : ""}<ul></ul>
<script type="module" src="src/page.js"></script>
</html>
`;
}

function page(empty) {
  const show = `const show = (list) => {
  document.querySelector("ul").innerHTML = list.map(({ name, ingredients }) =>
    \`<li><b>\${name}</b>\${ingredients.join(", ")}</li>\`).join("")${empty ? ` || "<li>${empty}</li>"` : ""};
};
`;
  const search = `import { search } from "./search.js";\n`;
  const typing = `document.querySelector("input").addEventListener("input", (event) => show(search(event.target.value)));\n`;
  return `import { recipes } from "./recipes.js";\n${empty ? search : ""}\n${show}${empty ? typing : ""}show(recipes);\n`;
}

/** The factory's limits and what it did today: statuses of its runs, newest first. */
export const FACTORY = { atOnce: 2, perDay: 12, today: ["running", "done", "done", "done"] };

export const FILES = {
  "package.json": JSON.stringify({ name: PROJECT, private: true, type: "module", scripts: { dev: "node server.js", test: "node --test", lint: "node --check src/search.js" } }, null, 2) + "\n",
  "src/recipes.js": `export const recipes = [
  { name: "Tomato soup", ingredients: ["tomato", "onion", "basil"] },
  { name: "Lentil curry", ingredients: ["lentils", "coconut milk", "ginger"] },
  { name: "Lemon pasta", ingredients: ["pasta", "lemon", "parsley"] },
];
`,
  "src/page.js": page(),
  "index.html": html(),
  "server.js": `import { readFile } from "node:fs/promises";
import http from "node:http";

const TYPES = { html: "text/html", js: "text/javascript" };

const server = http.createServer(async (request, response) => {
  const path = request.url === "/" ? "/index.html" : new URL(request.url, "http://localhost").pathname;
  try {
    const body = await readFile(new URL("." + path, import.meta.url));
    response.writeHead(200, { "content-type": TYPES[path.split(".").pop()] ?? "text/plain" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => console.log(server.address().port));
`,
};

const CLOSE_MATCH = `import { recipes } from "./recipes.js";

const words = (text) => text.toLowerCase().split(/\\s+/).filter(Boolean);

// True when a and b differ by at most one letter.
function close(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const rest = (text, from) => text.slice(from);
  return rest(a, i + 1) === rest(b, i + 1)
    || rest(a, i) === rest(b, i + 1)
    || rest(a, i + 1) === rest(b, i);
}

export function search(query, list = recipes) {
  return list.filter(({ name, ingredients }) => {
    const known = words([name, ...ingredients].join(" "));
    return words(query).every((word) =>
      known.some((item) => item.startsWith(word) || close(item, word)));
  });
}
`;

const PLAIN_MATCH = `import { recipes } from "./recipes.js";

export function search(query, list = recipes) {
  const wanted = query.trim().toLowerCase();
  return list.filter(({ name, ingredients }) =>
    [name, ...ingredients].some((text) => text.toLowerCase().includes(wanted)));
}
`;

const testsOf = (cases) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { search } from "../src/search.js";

const names = (query) => search(query).map((recipe) => recipe.name);

${cases.map(([title, query, found]) => `test("${title}", () => {
  assert.deepEqual(names("${query}"), ["${found}"]);
});
`).join("\n")}`;

/** In the order they are picked. The first is the one the demo keeps. */
export const ATTEMPTS = [
  {
    harness: "claude", name: "Recipe search", message: "feat: search recipes by name or ingredient",
    files: {
      "src/search.js": CLOSE_MATCH, "src/page.js": page("No recipes found"), "index.html": html("Name or ingredient"),
      "test/search.test.js": testsOf([["finds a name", "lemon", "Lemon pasta"], ["finds an ingredient", "ginger", "Lentil curry"], ["finds a misspelled word", "tomatoe", "Tomato soup"], ["needs every word", "soup basil", "Tomato soup"]]),
    },
    report: "Search works by name and ingredient. It also finds words with one wrong letter.",
    opened: "Pull request #42 is open. All 4 tests pass.",
  },
  {
    harness: "codex", name: "Search recipes", message: "feat: recipe search",
    files: {
      "src/search.js": PLAIN_MATCH, "src/page.js": page("No matching recipes"), "index.html": html("Search recipes"),
      "test/search.test.js": testsOf([["finds a name", "lemon", "Lemon pasta"], ["finds an ingredient", "ginger", "Lentil curry"]]),
    },
    report: "Search matches the typed text in names and ingredients.",
  },
];

/** The reviewer's answer; {1} and {2} name the attempts. */
export const REVIEW = {
  rows: [
    ["A misspelled word", "Still finds the recipe", "Finds nothing"],
    ["Two words", "Matches both, in any order", "Matches the exact phrase"],
  ],
  pick: 1, why: "It finds recipes even with a typo.", instead: "Choose {2} if you want the simplest code.",
};
