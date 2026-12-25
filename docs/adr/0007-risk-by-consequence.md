# 0007. Risk follows what a change can break, not its size

- **Status**: Accepted
- **Date**: 2026-12-23
- **Decision**: Do not rate a change high for its size alone, do not read risk rules from the PR's own checkout, and do not fit weights to past outcomes. `.harness/risk.yaml` names areas by consequence (merge checks, approvals and secrets, sandbox, deleted data, database, users' machines, packages), each with a reason in words. Rules come from the PR's base branch.
- **Why**: Only high waits for the owner, so high must mean danger. Over the 150 merged PRs before this record, size alone sent 5 to the owner, while `deploy/**`, hooks, `package.json` and the merge sweep had no rule. No PR in that window was reverted and one P1 task names one, too few to fit or prove a model; each rule guards a named harm instead. Reading rules from the checkout let a PR rate itself when the script ran in the PR's worktree. It beat a scored model (nobody can explain its number) and a model's judgment (the reviewer already adds that, and may only raise). 0002 stands: the map stays separate.
- **Revisit if**: the owner approves nearly every high PR of one area without a change, or a PR rated low or medium loses data, leaks a secret or breaks an install.
