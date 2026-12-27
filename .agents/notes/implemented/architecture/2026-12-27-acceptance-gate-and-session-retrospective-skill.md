# Agent Note: Add acceptance-gate skill and canonicalize symlink root checks

Status: implemented
Touches: skills/acceptance-gate/**, skills/unslop/scripts/verify-diff-hygiene.mjs, skills/adversarial-review/scripts/verify-review-proof.mjs, tests/**, .github/**, .claude-plugin/**, AGENTS.md, README.md, README.en.md

## Problem

The author reported that a full-corpus retrospective across 2,322 AI agent records (7 local stores and GitHub PRs across 26 repositories/workspaces; 761 blocker sessions, 547 deduplicated acceptance blockers, 955 logged rework rounds) showed that over 85% of high-severity defects escaped until after unit tests and linters passed; author self-checks caught only 9/547 (1.6%). The dominant blockers were coupled contract/config drift (29.6%), fix-induced "whack-a-mole" regressions (14.1%, driving 6–22 round PR loops), fake-green or unrun verification (12.8%), OS/CI/container asymmetry (10.8%), concurrency/lifecycle/security edges (~5.5%), dirty worktree/migration collisions (4.6%), requirement/scope drift (4.4%), stale context (4.2%), and visual/UX/external gates (~3.7%). During baseline verification of PR #6 on macOS, `verify-diff-hygiene.test.mjs:111` and `verify-review-proof.test.mjs:104` also exposed a live symlink bypass: `isOutsideRoot` compared `resolve()` without parent `realpathSync`, allowing `--snapshot` inside a `/tmp -> /private/tmp` root while Ubuntu CI stayed green.

## Decision

1. **Add a fifth independent skill, `acceptance-gate` (`v1.0.0`), backed by `skills/acceptance-gate/scripts/verify-acceptance.mjs`:**
   - Each session starts with the committed `.github/acceptance.json`. Explicit `--record` registers requirements, prior cases and sanitized blockers without running commands. Verification remains read-only. The release job runs `--project --base` with Git history and a clean checkout, compares earlier ledger versions, replays guards, verifies diagnostic negative controls and checks triggered content and signatures.
   - `--retro --inventory` compares reviewed IDs with an independently collected inventory, including native aliases and source health. Raw sessions stay local. Repeated evidence is idempotent. P0, repeat or three-round issues need a passing guard or a tracked waiver.
   - Reuses byte-identical `globSource` (now 8 glob-using scripts) and single static `parseArgs` options for `verify-governance-tree.mjs` ref-rot checking.
2. **Harden symlink containment across existing snapshot scripts (`unslop` v1.2.1, `adversarial-review` v1.2.1):** replace raw `resolve()` comparisons in `isOutsideRoot` with `canonicalizePath` (walks up to the first existing ancestor, applies `realpathSync`, and rejoins non-existent tail segments) and add symlink-alias negative-control tests so Linux CI exercises the escape path too.
3. **Wire all repository contracts:** update `.claude-plugin/marketplace.json`, `.github/doc-budgets.manifest.json`, `.github/docs-ownership.manifest.json` (updating bilingual `README` `#anchor` slices from 4 to 5 skills), `AGENTS.md`, `skills/sustainable-engineering/SKILL.md`, `tests/helpers.mjs`, `tests/contracts.test.mjs`, and bilingual `README.md` / `README.en.md`.

## Alternatives considered

- **Fold pre-delivery acceptance into `adversarial-review`.** Rejected: `adversarial-review` models an independent read-only reviewer breaking a diff after submission, whereas `acceptance-gate` governs the author's pre-handoff requirement matrix, coupled edits, regression freeze, manual-gate disclosure, and multi-session retrospective loop; combining them would exceed the 800-word companion ceiling.
- **Fold multi-session retrospectives into `sustainable-engineering` Workflow D.** Rejected: Workflow D handles single escaped production incidents (`docs/postmortem/`); mining hundreds of AI sessions across repositories and blocking unclosed recurring rework needs its own schema and executed gate without bloating core `SKILL.md`.
- **Ship prompt-only acceptance checklists.** Rejected: the original retrospective reported that self-checks caught 1.6% of blockers while missing fake greens, pipe-masked exits, coupled files, and partial session scans.

- **Keep the previous task file in a local temporary directory.** Rejected because another checkout cannot see it. Git provides review history and a common base for comparison.

## Consequences

- The repository publishes five independently installable skills backed by 10 zero-dependency Node.js 24+ scripts (8 sharing byte-identical `globSource`).
- Subjective quality (visual layout, cutout fidelity, story pacing) and external account gates (`403` notarization) stay explicitly labeled as `manual_gate` rather than disguised as automated exit `0`.
- Symlink-alias snapshots and `--out` paths inside `--root` now fail with exit `2` identically on macOS and Linux.
- Blocker references and commands are reviewed project inputs. A matched inventory cannot establish the quality of a review or rule out a source omitted from the export. Task coverage still requires review against the original request.
- The project check is intended to run on every PR. Making it required for merge is a separate repository setting.
