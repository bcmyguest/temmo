# 0005. Forge landing enables auto-merge behind a flag, and only for approved low-risk green heads

- **Status**: Accepted
- **Date**: 2026-12-06
- **Decision**: A forge provider (`lib/forge.ts`, `Forge`) merges a PR only through `gh pr merge --auto --rebase --match-head-commit <sha>`, and only when every check on that head is green, a task records approval of that head, and the risk level is `low` or `medium`. Do not merge a head without all four. A refused PR makes no forge call. The flag `TEMMO_FORGE_AUTO_MERGE` is off unless it is exactly `1`, and `run_in_terminal` stays as the off-by-default stopgap for landing that is not yet a forge merge. Do not push `main` directly; the provider only enables auto-merge on a PR.
- **Why**: The factory merge sweep (ADR 0004) already merges approved `team/*` PRs, but landing still needs a hand-run command when the sweep is off or a PR is outside its policy. A provider behind a flag lets approved work land without a terminal script, and the head pin (`--match-head-commit`) keeps a PR that moved after approval from merging, as the sweep does. Refusing unknown risk stops a missing risk record from merging. Alternatives: a GitLab provider now (no GitLab use in this repo yet, so it waits for `Forge` to have a second caller); running the merge in a terminal (the stopgap, off by default); and merging the PR directly (refused, it bypasses the checks).
- **Wiring** (F6, `docs/code-landing.md`): the phone's approve-and-land (`approveAndLand` in `lib/pr-flow.ts`) is the only caller of `landPr`. The provider runs the harness gate (`lib/merge-gate.ts`) before it sets `--auto`, so a high-risk head makes no forge call and blocks its task on the Merge/Hold ask. Every merge path now rebases (F1).
- **Revisit if**: the Harness² risk floor (#248) lands on main with a risk field a provider should read instead of the caller's `risk`, a second forge is needed, or auto-merge leaves a PR merged with a red check.

## Wiring

- The land path is `approveAndLand` in `lib/pr-flow.ts`. It reads `TEMMO_FORGE_AUTO_MERGE` through `forgeEnabled()` and calls `landPr` only when the flag is on; off, it refuses before any `gh` call.
- The harness gate runs before every merge call on the merge sweep, `mergePr` and the forge (`lib/merge-gate.ts`), bound to the head sha. A high-risk head makes no merge call and blocks its task on the Merge/Hold ask.
- Every landing path merges with `--rebase --match-head-commit <sha>`, one merge method (`docs/code-landing.md` F1).
