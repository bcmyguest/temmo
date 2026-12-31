/**
 * The demo's invented data: a recipe app, one task, and the change each agent makes. The code is real: the app diffs
 * it and runs CHECKS on it, and every line of REVIEW is true of it.
 */
export const PROJECT = "recipe-box";
export const TASK = "Add search to the recipe list. Find recipes by name or ingredient.";
export const ASK_PR = "Looks good. Open the pull request.";
export const PR_URL = "https://github.com/example/recipe-box/pull/42";
export const CHECKS = ["npm test", "npm run lint"];
export const MODELS = { claude: ["opus", "sonnet"], codex: ["gpt-5"] };

export const FILES = {
  "package.json": JSON.stringify({ name: PROJECT, private: true, type: "module", scripts: { test: "node --test", lint: "node --check src/search.js" } }, null, 2) + "\n",
  "src/recipes.js": `export const recipes = [
  { name: "Tomato soup", ingredients: ["tomato", "onion", "basil"] },
  { name: "Lentil curry", ingredients: ["lentils", "coconut milk", "ginger"] },
  { name: "Lemon pasta", ingredients: ["pasta", "lemon", "parsley"] },
];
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
      "src/search.js": CLOSE_MATCH,
      "test/search.test.js": testsOf([["finds a name", "lemon", "Lemon pasta"], ["finds an ingredient", "ginger", "Lentil curry"], ["finds a misspelled word", "tomatoe", "Tomato soup"], ["needs every word", "soup basil", "Tomato soup"]]),
    },
    report: "Search works by name and ingredient. It also finds words with one wrong letter.",
    opened: "Pull request #42 is open. All 4 tests pass.",
  },
  {
    harness: "codex", name: "Search recipes", message: "feat: recipe search",
    files: {
      "src/search.js": PLAIN_MATCH,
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
