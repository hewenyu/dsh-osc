# Agent Note: Replace prompt-only checks with standalone deterministic gates

Status: implemented
Touches: skills/*/scripts/*.mjs, tests/contracts.test.mjs, .github/workflows/verify.yml, .claude-plugin/marketplace.json

## Problem

After expanding to four skills, only `sustainable-engineering` (4 scripts) and `doc-stewardship` (`docs-context.mjs`) shipped mechanical enforcement; `unslop` and `adversarial-review` still depended entirely on prompt obedience for suppression detection, read-only cleanliness, and proof execution. Meanwhile, core rules (non-symlink `CLAUDE.md`, append-only directories, postmortem guardrails, bilingual parity, dependency notes, and mixed move/edit faces) lived only in prose or shell snippets; vendored downstream scripts lacked drift detection; `ratchet-baseline.mjs` hashed whole lines without SARIF input or cross-existing-file carry; `globSource` had drifted across scripts; push CI lacked symmetric override handling; and `tests/scripts.test.mjs` serialized 158 subprocess tests in one 1,974-line file.

## Decision

1. **Split the test suite into parallel per-tool files** (`tests/helpers.mjs`, `contracts`, `verify-doc-budgets`, `verify-agent-notes`, `ratchet-baseline`, `verify-md-links`, `docs-context`, plus tests for every new script) and verify byte-identical `globSource(glob, inBrace = false)` parity and behavioral equivalence across all glob-using scripts in `tests/contracts.test.mjs`.
2. **Keep the following checks independently executable:**
   - `ratchet-baseline.mjs`: canonical `globSource`, `"fingerprint": "line" | "match"`, native `--sarif <file>` with `"sourceRule"`, `--carry-existing` under `--prune --base` (default move rules remain strict), and `--allow-loosening` under check `--base`.
   - `verify-agent-notes.mjs`: `--allow-frozen-change` under `--base` (format rules stay enforced).
   - `verify-md-links.mjs` and `verify-doc-budgets.mjs`: canonical `globSource`.
   - `verify-governance-tree.mjs`: checks `AGENTS.md`/`CLAUDE.md` delegation and subtree duplication, postmortems (sections, guardrail links, inbound references), `--append-only` uniqueness and merge-base freeze, `--bilingual` structural/link parity, direct dependency additions requiring Agent Notes, and optional `--check-change-face`.
   - `sync-governance.mjs`: compares SHA-256 and line-2 version headers (`--check`) and upgrades vendored `scripts/governance/` copies (`--apply`).
3. **Enforce cleanup and review separately:**
   - `skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs`: [whole-repository comment checks](2026-12-31-repo-wide-comment-deletion.md) and external `--snapshot`/`--verify-clean`.
   - `skills/sustainable-engineering/scripts/verify-review-proof.mjs`: enforces external snapshots, validates `file:line` citations, executes `safetyFact` (`proofStep >= 4`) and `reproduced`/`verified` commands in isolated `TMPDIR`, and isolates refuted claims (`--drop-refuted`).
4. **Slim prompts and dogfood in CI:** delegate deterministic checks in `SKILL.md`/`references/` to the scripts, drop `--base` on `push` runs in CI templates so approved `governance-override` merges keep `main` green, budget `README.en.md` and live notes, commit `.github/docs-ownership.manifest.json`, standardize the declared runtime baseline and CI workflows on Node.js 24, and run all gates in `.github/workflows/verify.yml`.

## Alternatives considered

- **Keep shared runtime helper imports in `src/shared/` and bundle outputs.** Rejected for this release: adds a build step and generated-file check on top of four scripts; byte-equality enforcement in `tests/contracts.test.mjs` prevents `globSource` drift with zero build tooling while keeping every `.mjs` directly editable and copyable.
- **Keep regex blacklists for AI prose or Chinese calques.** Rejected: remains context-blind and repeats the false-positive failure mode already recorded in [2026-12-21-plain-language-in-existing-skills.md](../../archived/architecture/2026-12-21-plain-language-in-existing-skills.md).
- **Allow `ratchet-baseline.mjs --prune --base` to move allowances into modified existing files by default.** Rejected: relaxes the existing default negative control; explicit `--carry-existing` preserves strict default behavior while unblocking pure cross-file extraction PRs.
- **Leave `unslop` and `adversarial-review` script-free.** Rejected: prompt-only compliance consumes entry word budgets and cannot enforce read-only worktrees, suppression hygiene, or executed proof mechanically.

## Consequences

- Standalone zero-dependency scripts enforce deterministic invariants even when the skill prompt is not loaded.
- Semantic judgments (naming/reshaping quality, genuine alternatives in notes, domain-appropriate phrasing, and attack discovery) remain with humans and models.
- Parallel test files verify `globSource` parity and isolated execution.
