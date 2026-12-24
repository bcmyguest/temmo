# Harness² v2: ship-time disclosure, recorded verify, risk-gated review

Status: design, decisions in progress (operator, 2026-12-02). v1 is [Harness improvement](harness-improvement.md):
reflector, lesson library, start injection, probes. Its "v2 probes" item names the probe work in that file, not this plan.

## Goal

Load each piece of guidance at the moment it applies, prove each change with recorded checks, and let a
risk call decide what merges. Scripts do every step a script can do; a model handles only judgment.

Reuse targets, in priority order: (a) this repo, to the operator's satisfaction; (b) other projects that run
temmo; (c) projects that use `~/personal-skills`; (d) projects with neither.

## Decisions

| # | Question | Decision |
|---|---|---|
| Q1 | Base building block | Revised at R3.1: a portable core plus a thin temmo layer (first answer was temmo-first). |
| R3.1 | Coupling | Core scripts need only git, gh and prek: risk floor, recorded verify, CI watcher. They read a neutral `.harness/` folder (`risk.yaml`, `stages/*.md`, the PR template). The temmo layer only calls the core (tool hook, land, reviewer spawn, lessons). The core starts in its own folder here and moves to a standalone repo once it works. |
| Q2 | Ship-time trigger | All three: git hooks through prek, a PR template, and a temmo tool hook on `git commit` and `land`. Scripts handle CI ticks, check failures and CI watching. |
| Q3 | Proof | Recorded verify: one command runs the declared checks and records output and HEAD sha; a PR check fails when the sha differs from the branch head. |
| Q4 | Review | A gating reviewer on a different model. Review sets risk; risk decides what merges. |
| Q5 | Lessons | One shared library with harness tags, replacing per-harness libraries. |
| R2.1 | Risk source | A script sets a floor from facts (areas by consequence, lines changed, tests removed, checks; see Risk rules); the reviewer may raise it, never lower it, and cites why. |
| R2.2 | Merge threshold | Low and medium auto-merge; high waits for the operator. |
| R2.3 | Reviewer model | Per project. This repo: Halogen or Opus, whichever differs from the author. |
| R2.4 | CI | A script waits for every run, classifies failures (flake when a sibling run of the same commit passed), reruns a flake once, and wakes the author only on a real failure, with the failing log excerpt. In this repo a commit has one `tests` run, so no sibling can clear it: `npm test` itself reruns failed files one at a time, and what fails again wakes the author. |
| R2.5 | Declaring checks | prek config with stages (commit, push, manual verify); stage guidance in `.harness/stages/<stage>.md`. |
| R3.2 | Verdict record | The reviewer posts a PR comment and a `harness/review` commit status carrying the risk; branch protection requires the status, so a manual merge is gated too. |
| R3.3 | Order | One PR per step, Halogen drafts and Opus reviews: 1 ship-time stages, 2 recorded verify, 3 CI watcher, 4 risk script and gating reviewer, 5 shared lesson library. |
| R4.1 | Relation to [kcd-skills autopilot](https://github.com/kentcdodds/kcd-skills/tree/main/skills/autopilot) (MIT) | Rebuild: write our own core, borrowing its rungs and ship-pr design and reusing what bcmyguest projects already have. |
| R4.2 | Primitives | Lift kcd's catalog as `.harness/primitives.yaml` (entries: `name`, `summary`, `roots`, `adrs`), linked from `AGENTS.md`; agents read it before adding code and update `adrs` in the same PR. Risk stays in a separate `.harness/risk.yaml`. |
| R5.1 | Language | Contract first: the core is defined by its `.harness/` file formats, command names, exit codes and JSON in and out (as kcd's `ship-pr --input`), so any language can implement it. The reference implementation runs with `npx` for now. |
| R5.2 | Location | A folder in this repo now (`harness-core/`), split into its own repo once steps 1-4 work here. |
| E1 | Stage hint on every harness | Deny once per stage on Codex, Cursor, OpenCode and Pi; Claude keeps pre-call context. |

## Model: kcd-skills autopilot

Operator source (2026-12-02), read at commit `21b8959`. Its rungs map onto these decisions:

| v2 | autopilot |
|---|---|
| Primitives | Rung 3: primitives catalog linked from `AGENTS.md`; each entry lists code roots and the ADRs that shape it |
| Ship-time disclosure | Rung 1: small `AGENTS.md` map; rung 5: PR template (Intent, Why, Door, Cleanup, Testing, System recap); hooks run fast checks |
| Recorded verify | One verify command, local == CI; agents claim only what they ran; `health --sha` |
| CI watcher | `scripts/ship-pr.mjs` ticks one PR; exits 0 done/parked, 10 needs agent, 20 waiting, 30 needs state |
| Risk gate | low = CI green; medium = + AI reviewer + local proof; high = + human; "Always human" defines high |
| Lessons | KI: friction filed after every PR with a priority; agents fix highest first |

It adds an audit → interview → plan → one-setup-PR flow with scored rungs that v2 lacks.

## Reuse from bcmyguest projects

Survey, 2026-12-02 (read only; files read, not run).

| v2 piece | Lift from | Gap |
|---|---|---|
| Gate on push and PR | oncebitten `gate pre-push`, `gate pr`, proof hashes (`oncebitten:docs/gate.md`, `src/proof.rs`) | Rules are repo-specific |
| CI watcher | `.temmo/scripts/ci-wait.mjs` (exit 0/1/2) + `personal-skills:skills/babysit-pr` rerun bucket | No tick loop, no rerun, no "needs agent" exit |
| Hooks | `.pre-commit-config.yaml`, `personal-skills:skills/pre-commit-setup`, template-* repos | `setup_prek.sh` skips pre-push |
| PR description | `skills/land/SKILL.md`, `personal-skills:skills/land-change` | No PR template file in any repo |
| Path-based gating | `spec/tla/MAP.json`, `tools/tla-tie.mjs`, `dangerfile.ts` | Maps to specs, not risk tiers |
| Reviewer | `personal-skills:skills/audit-agent-diff`, `independent-review`, wteam reviewer roles | No risk output, no commit status |
| Lessons | `lib/lessons.ts`, OKF memory | Coupled to the temmo state dir |
| Release | template-* `cliff.toml`, `release.yml` | none |

No counterpart: primitives catalog, ADR directory with "Revisit if", a self-verification control CLI,
risk tiers with auto-merge, flags and rollback runbook, restore-tested backups, triage labels, cleanup automations.

## Steps

1. **Ship-time stages.** 1a (Built 2026-12-03): `setup_prek.sh` installs the pre-push hook; `.harness/stages/{commit,push,pr,review}.md`
   hold stage guidance; the land, CI-wait, golden and deploy lines leave `.temmo/tool-guidance.md`, so they
   stop riding on every prompt; `.github/pull_request_template.md`. 1b (Built 2026-12-03): the temmo tool hook prints the stage
   file when an agent runs `git commit`, `git push` or land. 1d (Built 2026-12-03, E1): Codex, Cursor, OpenCode and Pi get the same stage text as a
   denial of the first commit, push or land per session and stage (the only pre-call output verified on all four); the
   agent re-runs the command and later calls pass. Every supported harness must get each v2 piece. 1c (Built 2026-12-03): `AGENTS.md` becomes
   kcd's map: one paragraph on what the project is, the single verify command, then one link per task
   (contributing, primitives catalog, decisions, shipping a PR, filing friction). The child-agent rules
   move to the stage file or doc that owns each; `.harness/primitives.yaml` and `docs/adr/` start with
   this repo's entries.
2. **Recorded verify.** (Built 2026-12-05) `harness verify` runs the prek `manual` stage and writes output and HEAD sha into the
   PR body; a CI job fails when the recorded sha differs from the head. Core: `harness-core/verify.mjs`;
   the declared checks are the `manual` hooks in `.pre-commit-config.yaml`; CI: `.github/workflows/recorded-verify.yml`,
   on unless the repo variable `HARNESS_VERIFY_REQUIRED` is `false` (an unset variable counts as on). Now: `request_pr` and
   `temmo land` write the record on the head they push (lib/verify-record.ts; the runner runs it, since sandboxes have no gh),
   and a failing verify is recorded as failing and reported to the author. Each push replaces the record.
   The checks run as CI's test job does: a checkout without `node_modules` links the main checkout's when the lockfiles
   match, else runs `npm ci`; the env keeps only PATH and locale, with a scratch HOME, XDG_CONFIG_HOME and CODEX_HOME,
   `GIT_CONFIG_GLOBAL=/dev/null` and `TEMMO_PG_PORT=1` (Postgres tests skip). mise keeps its dirs under the real HOME and the runner's node directory leads PATH. Such a record carries an `- env: hermetic v2`
   line. Two minutes after each start, then every 10 minutes, the runner re-records every open `team/*` PR whose record failed
   at its head without that line, in a detached temp worktree (`rerecordStaleVerifies`). In the same pass it takes, per task,
   the newest approved `team/*` PR whose run ended and whose record is missing, stale or red on a base behind `main`: it
   rebases the PR onto `origin/main`, pushes only when the patch-id is unchanged, carries the approval to the new head
   (`restacked <old> as <new>`), and records the verify there (`refreshRedVerifies`, lib/verify-refresh.ts). A conflict or
   a changed diff leaves the PR where it is. A red record on a base that already holds `main` is a real failure for the builder.
3. **CI watcher.** (Built 2026-12-05) A script waits for every run, reruns a flake once, and wakes the author only on a real failure.
   Core: `harness-core/ci.mjs`, `harness ci <pr>`. A failed check is a flake when a sibling run of the same workflow on
   the head commit passed; its run's `attempt` records the one rerun, so the script keeps no state. Exits 0 all passed,
   10 a real failure (with the `--log-failed` excerpt), 20 still waiting (`--once` or `--timeout`), 2 a gh error.
   Built in lib/pr-ci.ts (`decidePrCi`, `runPrCiTick`): one action per head sha. Exit 0 is a progress note "CI green at <sha>, ready to land";
   10 wakes the author once with the failing jobs and excerpts; 20 sends nothing; 2 notes a gh error to the operator once per sha.
   Now: the runner starts `watchPrCi` (runner/runner.ts, after a PR request answers done) for every session PR, a solo thread's
   included, and the author is the session that asked. The watch looks every minute for up to 120 looks and stops on exit 0 or 10.
   One watch per PR: a new request for the PR stops the older watch and starts one that carries its ledger, so an update request
   on the same head wakes no one twice. Runner shutdown stops every watch. The wake limit is one per head sha, not the two of
   patternCheckWakes (lib/pattern-checks.ts): that limit is for pattern runs, and a second wake on a head repeats the same failure.
   Open: the watch lives in the runner process, so a runner restart drops it; a PR still open then is not re-watched.
4. **Risk and review.** A script computes the floor from `.harness/risk.yaml`; a reviewer on another model
   raises it if warranted and posts `harness/review`; low and medium auto-merge. Built in `harness-core/`
   (`harness risk`, `harness review`, `harness gate`; see its README): the floor, the raise-only verdict, the
   reviewer-model check, the status and the merge decision. Three merge paths run the same gate,
   through `lib/merge-gate.ts`, before their merge call: `mergePr` in `lib/land.ts` (after the checks test, before
   `gh pr merge --rebase`), the merge sweep in `lib/merge-sweep.ts` (after its checks test, before
   `gh pr merge --rebase`) and the forge provider in `lib/forge.ts` (before `gh pr merge --auto --rebase`).
   On each: low and medium merge; high is held for the operator, so no merge happens and the task is blocked on a
   Merge/Hold ask, asked once per head (`mergePr` gets the `hold` callback; the sweep and the phone's approve-and-land
   write the same ask); an operator's Merge answer at that head passes it; a head that moved, a wait or a gate error
   refuses, failing closed. Nothing else posts `harness review`, so when the gate waits on no status at an approved head,
   the sweep posts it: the risk the approval names (`approved <sha> risk high: <why>`) or the floor, author the run's
   engineer model, reviewer the approving role's model; equal or unknown models post nothing and wait. The forge path gates once, when it enables auto-merge. `--match-head-commit` pins that
   enable to the head the gate read, but a later push is not re-gated by the forge path, so auto-merge already
   enabled on a PR is the one gap. Not yet built: the status is not yet a required branch-protection check (the
   operator's call).
5. **Shared lessons.** One library with harness tags; the per-harness libraries migrate into it. Built: one `lessons.json` per project at `<stateDir>/<project>/harness-lessons/`, each lesson tagged with its harnesses (or `all`); a start injects its harness's and `all` lessons; `migrated.json` marks the one-time fold of the old per-harness files, which a second run leaves alone.

## Risk rules

`harness risk`, `review` and `gate` read `.harness/risk.yaml` from the PR's base branch on GitHub, never from the
checkout they run in. The highest level any rule sets is the floor, and each rule prints its reason.

| Section | Meaning |
|---|---|
| `areas.<name>` | `level`, `why` (the words the operator reads) and `paths`. With `lines`, it fires only when an added or removed line holds one of the texts; `removes` reads removed lines alone. |
| `uncounted.<kind>` | Files whose lines do not count toward size: tests, docs, lockfile, generated files, pictures. Every other rule still reads them. |
| `diff` | Changed lines of code per level. temmo sets only `medium`: size alone never waits. |
| `tests` | `files`: the globs the test command runs. `removed`: a test file loses cases, or leaves those globs. `skipped`: a case is switched off for good. |
| `checks` | What a failed check and a missing recorded verify raise to. |
| `paths.<level>` | Plain globs without a reason, for a small repo. |

It fails closed. The floor is high when the file list is incomplete, the head moves during the read, the PR names no base, the rules cannot be fetched
or parsed, or they rate nothing high. A patch GitHub leaves out counts as holding every listed line. A rename counts at
both names. A base branch without the file gets the default rules in `harness-core/bin/harness.mjs`.

The script cannot see a weakened assertion, a missing check in a new route, or a danger spelled another way. The
reviewer looks for those and may raise the level.

## Flow

```mermaid
flowchart LR
  commit[git commit] -->|prek commit stage + commit.md| push[git push]
  push -->|prek push stage| verify[temmo verify]
  verify -->|output + HEAD sha| pr[PR from template]
  pr --> risk[risk script floor]
  risk --> review[gating reviewer, other model]
  review -->|risk ≥ floor| gate{risk}
  pr --> ci[CI watcher script]
  ci -->|flake: rerun once| ci
  ci -->|real failure: wake author| author[author agent]
  gate -->|low/medium + CI green + sha matches| merge[auto-merge]
  gate -->|high| operator[operator]
```

## Inputs

- v1 map: runner report, 2026-12-02 (load timing, enforced vs advised checks, portability). Gaps it found:
  ship-time guidance rides on every prompt (`scripts/temmo-hook.mjs:99`, `.temmo/tool-guidance.md`);
  `land --proof` pastes text unchecked (`lib/land.ts:167`); lessons split per harness (`lib/lessons.ts:90`).
- Inventory: runner report, 2026-12-02. `setup_prek.sh:20` installs only the pre-commit and commit-msg hooks,
  so a fresh clone never runs the pre-push hooks `tla-tie` and `oncebitten-gate-system`; this checkout has a
  pre-push hook installed by hand. `mergePr` (`lib/land.ts:219-228`) is the one path every merge takes: the risk
  gate belongs between the checks test and `gh pr merge`, bound to the head sha. `land request` requires no
  proof (`lib/land-cli.ts:89-105`).
- Talk transcript (https://www.youtube.com/watch?v=Zo4hSRXD1Ww): pending.

## Open

- How many high PRs the operator wants to see: the areas in `.harness/risk.yaml` set it (docs/adr/0007).
- PR template contents and where the reviewer's verdict is posted.
- Rollout order and what ships first.
