// What the PR panel says when it cannot list PRs. A missing gh is the common case on a fresh host, and the raw spawn error
// names no fix, so it gets a sentence that says what to install.
export function prListMessage(error: string): string {
  if (/ENOENT/.test(error) && /\bgh\b/.test(error)) return "GitHub CLI (gh) is not installed on this host, so open PRs can't be listed. Install gh and sign in, then reload.";
  return error;
}
