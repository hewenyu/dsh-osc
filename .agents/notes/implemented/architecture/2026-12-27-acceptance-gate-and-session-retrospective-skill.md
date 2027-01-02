# Agent Note: Persist acceptance checks across sessions and canonicalize symlink roots

Status: implemented
Touches: skills/sustainable-engineering/scripts/verify-{acceptance,diff-hygiene,review-proof}.mjs, skills/sustainable-engineering/references/{acceptance-matrix-and-proof,session-retrospective-loop}.md, tests/verify-acceptance.test.mjs, .github/acceptance.json

## Problem

The author reported that a full-corpus retrospective across 2,322 AI agent records (7 local stores and GitHub PRs across 26 repositories/workspaces; 761 blocker sessions, 547 deduplicated acceptance blockers, 955 logged rework rounds) showed that over 85% of high-severity defects escaped until after unit tests and linters passed; author self-checks caught only 9/547 (1.6%). The dominant blockers were coupled contract/config drift (29.6%), fix-induced "whack-a-mole" regressions (14.1%, driving 6–22 round PR loops), fake-green or unrun verification (12.8%), OS/CI/container asymmetry (10.8%), concurrency/lifecycle/security edges (~5.5%), dirty worktree/migration collisions (4.6%), requirement/scope drift (4.4%), stale context (4.2%), and visual/UX/external gates (~3.7%). During baseline verification of PR #6 on macOS, `verify-diff-hygiene.test.mjs:111` and `verify-review-proof.test.mjs:104` also exposed a live symlink bypass: `isOutsideRoot` compared `resolve()` without parent `realpathSync`, allowing `--snapshot` inside a `/tmp -> /private/tmp` root while Ubuntu CI stayed green.

## Decision

1. **Verify project acceptance through `skills/sustainable-engineering/scripts/verify-acceptance.mjs`:**
   - Each session starts with the committed `.github/acceptance.json`. Explicit `--record` registers requirements, prior cases and sanitized blockers without running commands. Verification remains read-only. The release job runs `--project --base` with Git history and a clean checkout, compares earlier ledger versions, replays guards, verifies diagnostic negative controls and checks triggered content and signatures.
   - `--retro --inventory` compares reviewed IDs with an independently collected inventory, including native aliases and source health. Raw sessions stay local. Repeated evidence is idempotent. P0, repeat or three-round issues need a passing guard or a tracked waiver.
   - Reuses byte-identical `globSource` (now 8 glob-using scripts) and single static `parseArgs` options for `verify-governance-tree.mjs` ref-rot checking.
2. **Harden symlink containment across snapshot scripts:** resolve the nearest existing ancestor with `realpathSync` before appending the remaining path. Exercise symlink aliases on Linux and macOS.
3. **Wire all repository contracts:** check the project ledger in CI, including diagnostics, changes to coupled files and fresh-clone replays.

## Alternatives considered

- **Let independent review replace author acceptance.** Rejected: a reviewer can refute a claim about a diff without establishing that every requirement is covered or every manual gate signed off.
- **Treat recurring rework as a single production incident.** Rejected: identifying repeat failures across sessions requires an independent inventory and persistent checks, not just one postmortem.
- **Ship prompt-only acceptance checklists.** Rejected: the original retrospective reported that self-checks caught 1.6% of blockers while missing fake greens, pipe-masked exits, coupled files, and partial session scans.

- **Keep the previous task file in a local temporary directory.** Rejected because another checkout cannot see it. Git provides review history and a common base for comparison.

## Consequences

- The [engineering workflow](2027-01-01-one-engineering-workflow.md) keeps author acceptance distinct from independent review.
- Subjective quality (visual layout, cutout fidelity, story pacing) and external account gates (`403` notarization) stay explicitly labeled as `manual_gate` rather than disguised as automated exit `0`.
- Symlink-alias snapshots and `--out` paths inside `--root` now fail with exit `2` identically on macOS and Linux.
- Blocker references and commands are reviewed project inputs. A matched inventory cannot establish the quality of a review or rule out a source omitted from the export. Task coverage still requires review against the original request.
- The project check is intended to run on every PR. Making it required for merge is a separate repository setting.
