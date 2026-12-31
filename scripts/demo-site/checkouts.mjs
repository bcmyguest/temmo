// The two invented repositories: a base commit on main and one worktree per thread, each with real edits the diff reads.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PROJECT = "harbor-web";
export const API = "harbor-api";

const lines = (...rows) => rows.join("\n") + "\n";
const IDENTITY = ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", "-c", "commit.gpgsign=false"];

const BASE = {
  [PROJECT]: {
    "src/checkout/webhook.ts": lines(
      "import { post } from \"./http\";", "", "const WAIT_MS = 1000;", "",
      "export async function deliver(event: WebhookEvent) {", "  for (;;) {", "    const response = await post(event);",
      "    if (response.ok) return;", "    await sleep(WAIT_MS);", "  }", "}"),
    "src/checkout/webhook.test.ts": lines(
      "test(\"a failed delivery is sent again\", async () => {", "  await deliver(event);", "  expect(sent).toHaveLength(2);", "});"),
    "src/checkout/errors.ts": lines("export const errors = {", "  declined: \"Payment declined. Retry\",", "  offline: \"Connection lost. Retry\",", "};"),
    "src/settings/page.css": lines(".settings { display: grid; gap: 24px; padding: 24px; }", ".save-bar { position: static; }"),
    "src/settings/notifications.tsx": lines("export const Notifications = () => (", "  <section>", "    {all.map(row)}", "  </section>", ");"),
    "src/onboarding/welcome.tsx": lines(
      "export const Welcome = () => (", "  <header>", "    <h1>Welcome to the best way to sell online</h1>", "    <p>The simplest way to sell online, for everyone.</p>",
      "    <button>Submit</button>", "  </header>", ");"),
    "src/catalog/card.tsx": lines("export const Card = ({ product }: { product: Product }) => (", "  <article>", "    <h3>{product.name}</h3>", "    <p>{product.price}</p>", "  </article>", ");"),
  },
  [API]: {
    "src/export/csv.ts": lines("const columns = [\"customer\", \"total\"];", "", "export const toCsv = (invoices: Invoice[]) =>",
      "  [columns, ...invoices.map(row => [row.customer, row.total])].join(\"\\n\");"),
    "src/export/csv.test.ts": lines("test(\"exports one row per invoice\", () => {", "  expect(toCsv([invoice]).split(\"\\n\")).toHaveLength(2);", "});"),
    "src/api/limits.ts": lines("export function limitHeaders(res: Response, quota: Quota) {", "  res.set(\"X-RateLimit-Limit\", String(quota.limit));", "}"),
    "README.md": lines("# Harbor API", "", "Orders, invoices and payments for Harbor."),
  },
};

/** The worktrees: a folder name, its branch, its commit message and the files it changes. */
const TREES = {
  checkout: [PROJECT, "checkout-retry", "checkout-retry", "Back off and stop after five tries", {
    "src/checkout/webhook.ts": lines(
      "import { post } from \"./http\";", "", "const WAIT_MS = 1000;", "const MAX_TRIES = 5;", "",
      "export async function deliver(event: WebhookEvent) {", "  for (let attempt = 1; ; attempt++) {", "    const response = await post(event);",
      "    if (response.ok) return;", "    if (attempt === MAX_TRIES) throw new DeliveryError(event.id, response.status);",
      "    await sleep(WAIT_MS * 2 ** (attempt - 1));", "  }", "}"),
    "src/checkout/webhook.test.ts": lines(
      "test(\"a failed delivery is sent again\", async () => {", "  await deliver(event);", "  expect(sent).toHaveLength(2);", "});", "",
      "test(\"delivery stops after five tries\", async () => {", "  await expect(deliver(broken)).rejects.toThrow(DeliveryError);", "  expect(waits).toEqual([1000, 2000, 4000, 8000]);", "});"),
    "src/checkout/errors.ts": lines("export const errors = {", "  declined: \"Payment declined. Try again\",", "  offline: \"Connection lost. Try again\",", "};"),
  }],
  settings: [PROJECT, "settings-polish", "fix/settings-polish", "Keep Save on screen at 360 px", {
    "src/settings/page.css": lines(".settings { display: grid; gap: 16px; padding: 16px; }", ".save-bar { position: sticky; bottom: var(--tab-bar-height); }"),
  }],
  spacing: [PROJECT, "settings-groups", "fix/settings-groups", "Group the notification switches", {
    "src/settings/notifications.tsx": lines("export const Notifications = () => (", "  <section>", "    <Group title=\"Orders\">{orders.map(row)}</Group>", "    <Group title=\"Shop\">{shop.map(row)}</Group>", "  </section>", ");"),
  }],
  onboarding: [PROJECT, "onboarding-copy", "copy/onboarding", "Shorten the welcome text", {
    "src/onboarding/welcome.tsx": lines(
      "export const Welcome = () => (", "  <header>", "    <h1>Open your shop today</h1>", "    <p>Add a product, share the link, get paid.</p>",
      "    <button>Submit</button>", "  </header>", ");"),
  }],
  // The comparison's two attempts, on the branches the app names (lib/comparison.ts attemptBranch).
  noteFirst: [PROJECT, "low-stock-1", "compare/00000000-1", "Show a low stock note on product cards", {
    "src/catalog/card.tsx": lines("const LOW_STOCK = 5;", "", "const noteOf = (stock: number) => {", "  if (stock === 0) return \"Sold out\";", "  return stock <= LOW_STOCK ? `Only ${stock} left` : \"\";", "};", "",
      "export const Card = ({ product }: { product: Product }) => {", "  const note = noteOf(product.stock);", "  return (", "    <article>", "      <h3>{product.name}</h3>", "      <p>{product.price}</p>",
      "      {note && <p className=\"stock\">{note}</p>}", "    </article>", "  );", "};"),
    "src/catalog/card.test.tsx": lines("test(\"five or fewer show how many are left\", () => {", "  expect(card({ stock: 3 })).toContain(\"Only 3 left\");", "});", "",
      "test(\"a sold-out product says so\", () => {", "  expect(card({ stock: 0 })).toContain(\"Sold out\");", "});", "",
      "test(\"six show no note\", () => {", "  expect(card({ stock: 6 })).not.toContain(\"left\");", "});"),
  }],
  noteSecond: [PROJECT, "low-stock-2", "compare/00000000-2", "Show how many products are left", {
    "src/catalog/card.tsx": lines("export const Card = ({ product }: { product: Product }) => (", "  <article>", "    <h3>{product.name}</h3>", "    <p>{product.price}</p>", "    {product.stock <= 5 && <p>Only {product.stock} left</p>}", "  </article>", ");"),
    "src/catalog/card.test.tsx": lines("test(\"shows how many are left\", () => {", "  expect(card({ stock: 3 })).toContain(\"Only 3 left\");", "});"),
  }],
  invoice: [API, "invoice-csv", "fix/invoice-csv", "Add number and date to the CSV export", {
    "src/export/csv.ts": lines("const columns = [\"number\", \"date\", \"customer\", \"total\"];", "", "export const toCsv = (invoices: Invoice[]) =>",
      "  [columns, ...invoices.map(row => [row.number, row.date.slice(0, 10), row.customer, row.total])].join(\"\\n\");"),
    "src/export/csv.test.ts": lines("test(\"exports one row per invoice\", () => {", "  expect(toCsv([invoice]).split(\"\\n\")).toHaveLength(2);", "});", "",
      "test(\"starts with the invoice number and date\", () => {", "  expect(toCsv([invoice])).toContain(\"INV-1042,2026-03-02\");", "});"),
  }],
  limits: [API, "rate-limit-headers", "fix/rate-limit-headers", "Send the remaining quota and the reset time", {
    "src/api/limits.ts": lines("export function limitHeaders(res: Response, quota: Quota) {", "  res.set(\"X-RateLimit-Limit\", String(quota.limit));",
      "  res.set(\"X-RateLimit-Remaining\", String(quota.remaining));", "  res.set(\"X-RateLimit-Reset\", String(quota.resetSeconds));", "}"),
  }],
  docs: [API, "payments-doc", "docs/payments-webhook", "Document the webhook signature", {
    "docs/payments-webhook.md": lines("# Payments webhook", "", "Every request carries a `Harbor-Signature` header: a time and an HMAC of the body.", "",
      "1. Reject a time more than five minutes old.", "2. Compute the HMAC of the time and the raw body.", "3. Compare the two in constant time."),
  }],
};

const write = (root, files) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};

/** Creates both repositories under dir; returns the roots and each worktree's path, branch, commits, patch and numstat. */
export function createCheckouts(dir) {
  const git = (cwd, ...args) => execFileSync("git", [...IDENTITY, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd();
  const roots = {};
  for (const [project, files] of Object.entries(BASE)) {
    const root = roots[project] = join(dir, project);
    write(root, files);
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "Start the shop");
  }
  const trees = {};
  for (const [key, [project, name, branch, message, edits]] of Object.entries(TREES)) {
    const path = join(roots[project], ".claude", "worktrees", name);
    git(roots[project], "worktree", "add", "-q", "-b", branch, path, "main");
    write(path, edits);
    git(path, "add", "-A");
    git(path, "commit", "-q", "-m", message);
    trees[key] = { project, path, branch, base: git(path, "rev-parse", "main"), commit: git(path, "rev-parse", "HEAD"),
      patch: git(path, "diff", "main...HEAD") + "\n", numstat: git(path, "diff", "--numstat", "main...HEAD") };
  }
  return { roots, trees };
}
