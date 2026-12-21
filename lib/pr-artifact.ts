// Proof as a GitHub Pull Request Artifact (public preview, 2026-12-15): a Markdown document attached to the PR and
// pinned to the commit it describes, so a reviewer sees which head the proof covers and screenshots render.
// docs: https://docs.github.com/en/pull-requests/reference/pull-request-artifacts
//
// The preview sits behind a per-account flag, so publishing is best effort: it never throws, and the fenced text proof in
// the PR body (lib/land.ts prBody, lib/sandbox-pr.ts prBody) stays as the fallback a reviewer always has.
// It goes through REST with `gh api`, not the gh-pr-artifact extension: that extension is not installed with gh, and
// the REST path needs only the gh login request_pr already uses.
import type { LandRun } from "./land.ts";

export const PROOF_ARTIFACT = "temmo-proof";
/** Well under GitHub's body limits and the argv limit for one `gh api -f` value. */
export const ARTIFACT_MAX = 60_000;
const PR_URL = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)\/?$/;
const SHA = /^[0-9a-f]{40}$/;
// A Markdown image on a line of its own with an https source: a screenshot the agent uploaded and named in its proof.
const IMAGE = /^\s*!\[[^\]\n]*\]\(https:\/\/[^\s)]+\)\s*$/;

export type ArtifactResult =
  | { status: "published"; name: string; commit: string }
  | { status: "unavailable"; reason: string }
  | { status: "skipped"; reason: string };

/** owner, repo and PR number from a github.com PR URL; null for any other forge. */
export function prCoordinates(url: string): { owner: string; repo: string; number: number } | null {
  const match = PR_URL.exec(url.trim());
  return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : null;
}

/** A fence longer than any backtick run in text, so the proof cannot close it early. */
function fence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** The artifact body: the commit it covers, any screenshots the proof names, then the proof verbatim. */
export function proofArtifact({ proof, commit, branch }: { proof: string; commit: string; branch?: string }): string {
  const text = proof.trim() || "No proof supplied.";
  const images = text.split("\n").filter((line) => IMAGE.test(line)).map((line) => line.trim());
  const head = `# Proof\n\nCovers commit \`${commit}\`${branch ? ` on \`${branch}\`` : ""}. A later push needs a new proof.\n`;
  const shots = images.length ? `\n## Screenshots\n\n${images.join("\n\n")}\n` : "";
  const marker = fence(text);
  const body = `${head}${shots}\n## Output\n\n${marker}text\n${text}\n${marker}\n`;
  if (body.length <= ARTIFACT_MAX) return body;
  const room = ARTIFACT_MAX - (head.length + shots.length + 80);
  return `${head}${shots}\n## Output (clipped)\n\n${marker}text\n${text.slice(0, Math.max(0, room))}\n${marker}\n`;
}

const lastLine = (text: unknown): string => String(text ?? "").trim().split("\n").pop() ?? "";

/**
 * Publishes proof as the PR's `temmo-proof` artifact, pinned to ref's commit. A PUT replaces the artifact, so each
 * request_pr leaves one artifact naming the newest head. Resolves the outcome; never rejects.
 */
export async function publishProofArtifact({ url, proof, ref, run, cwd, name = PROOF_ARTIFACT }: {
  url: string; proof: string; ref: string; run: LandRun; cwd: string; name?: string;
}): Promise<ArtifactResult> {
  try {
    const pr = prCoordinates(url);
    if (!pr) return { status: "skipped", reason: "not a github.com PR" };
    if (!proof.trim()) return { status: "skipped", reason: "no proof to attach" };
    const parsed = await run("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd, encoding: "utf8" });
    const commit = parsed.status === 0 ? parsed.stdout.trim() : "";
    if (!SHA.test(commit)) return { status: "skipped", reason: `no commit for ${ref}` };
    const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;
    const put = await run("gh", [
      "api", "--method", "PUT", `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/artifacts/${name}`,
      "-f", "type=generic", "-f", `commit_oid=${commit}`, "-f", `body=${proofArtifact({ proof, commit, ...(branch ? { branch } : {}) })}`,
    ], { cwd, encoding: "utf8" });
    if (put.status === 0) return { status: "published", name, commit };
    const said = lastLine(put.stderr) || `exit ${put.status}`;
    // 404: the preview is not enabled for this account or repo; the endpoint does not exist for it.
    if (/\b404\b|Not Found/i.test(said)) return { status: "unavailable", reason: `PR artifacts are not enabled here (${said})` };
    return { status: "unavailable", reason: said };
  } catch (error) {
    return { status: "unavailable", reason: (error as Error)?.message || String(error) };
  }
}

/** One line for the agent, the channel or the CLI. */
export function artifactPhrase(result: ArtifactResult): string {
  if (result.status === "published") return `proof attached as PR artifact ${result.name} at ${result.commit.slice(0, 12)}`;
  return `proof stays as text in the PR body; no PR artifact: ${result.reason}`;
}

/** Writes the land CLI's stderr line. A skipped publish says nothing, so stdout stays the PR URL. */
export function reportArtifact(err: { write: (chunk: string) => void }, result: ArtifactResult): void {
  if (result.status !== "skipped") err.write(`temmo: land: ${artifactPhrase(result)}\n`);
}
