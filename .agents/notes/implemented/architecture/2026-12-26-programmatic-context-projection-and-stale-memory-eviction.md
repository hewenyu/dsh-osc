# Agent Note: Project bounded task context from repository artifacts and evict stale memory in CI

Status: implemented
Touches: skills/sustainable-engineering/**, skills/doc-stewardship/**, tests/**, .github/**, AGENTS.md

## Problem

Finite-context coding agents degrade even when individual Markdown files stay within word ceilings. Three structural gaps remain: (1) stale file paths, flags, and script commands inside `AGENTS.md` or `docs/` carry instruction-hierarchy privilege and can override working, tested code; (2) keyword `rg` over a growing `.agents/notes/` tree misses vocabulary-mismatched constraints while superseded decisions remain in `implemented/` as rival values competing for attention; and (3) file-level ownership routing pulls whole multi-thousand-word documents (such as full bilingual READMEs) without counting the combined task working set or naming coupled edit contracts.

## Decision

Keep all state inside the Git repository and project bounded, verified context slices through standalone zero-dependency scripts (zero external sidecar memory):

1. **Observed-vs-intended discrepancy rule and scoped ref-rot checks (`sustainable-engineering` v1.5.0):** `verify-governance-tree.mjs` statically checks concrete paths/globs, `node <script>` targets (skipping missing canonical `scripts/governance/ratchet-baseline.mjs` only while unadopted locally and at merge-base), isolated subshell/pipeline `cd <dir>` transitions, `npm/pnpm/yarn run <script>` entries, and flags backed by a single static `node:util` `parseArgs({ options: ... })` literal (honoring `allowNegative: true` for boolean options only) — emitting advisory warnings whenever parsing or cwd is dynamic — without executing Markdown commands. `templates/AGENTS.md` omits static directory trees, requires reporting observed-vs-intended disagreements instead of letting code silently override requirements or prose, and favors direct negative guardrails.
2. **Decentralized L0–L3 note projection and supersession eviction (`verify-agent-notes.mjs` v1.5.0):** Optional `Touches:` (brace-safe comma splitting so `src/**/*.{ts,tsx}` stays intact) and `Supersedes:` headers keep parallel branches index-free. `--for-paths` and `--for-base` emit lightweight L2 candidate metadata (`implemented` active constraints, `proposed` unshipped proposals, `rejected` options) with exact line-span `coreWords` covering `#decision` (or `#proposal`) through `#alternatives-considered` so retrieval hits never force full-file L3 reads. Once an `implemented/` or `archived/` note declares `Supersedes: X`, CI fails until `X` moves to `archived/` with `Archived: yyyy-mm-dd`.
3. **Section-sliced, coupled, and byte-guarded working sets (`doc-stewardship` v1.3.0):** `docs-context.mjs` supports `doc.md#anchor` slices (block-first heading detection for Setext/ATX headings while rejecting bare inline-code pseudo-headings), `owners[].coupled` whole-file contracts, monotonic elementary-segment dense-file UTF-8 byte guards (`maxContextWords` remains a deterministic size proxy, not an exact token count), `archived/` pin exclusion from active reading lists (`--check` exits 1; `--base` retains them in `historicalCandidates`), skill template `AGENTS.md` exclusion, and `--base` matching current vs. base manifests independently (`declaredContext`/`unmappedPaths`/budget current-only, `sectionTouched` vs `fileTouched`). `stewardship-workflows.md` prescribes itemized delta doc updates.

## Alternatives considered

- **Store multi-session progress and memory in an external sidecar store or `TMPDIR` handoff database.** Rejected: bypasses Git review and CI gates, drifts across commits into another source of stale instructions, and breaks single-repository truth; multi-PR work already tracks active `Acceptance criteria` and rejected options inside `.agents/notes/proposed/`.
- **Use LLM-generated trajectory/document compaction summaries or token/line code pruners.** Rejected: lossy LLM summaries drop most structured details and mask failing trajectories, line-pruned code breaks exact patch application, and mid-session prompt rewrites invalidate KV prefix caches.
- **Add a central `.agents/notes/INDEX.md` mapping paths to notes.** Rejected: serializes parallel branches on one file; in-note `Touches:` and `Supersedes:` headers remain conflict-free while supporting deterministic queries.

## Consequences

- Dedicated `scripts/*.mjs` ownership rules route edits directly to bilingual script-contract tables and `#decision`/`#alternatives-considered` slices within the existing `2800` / `3600` budgets.
- Obsolete decisions leave `implemented/` in the same change that supersedes them, removing rival instructions from active context.
- Verified by parallel positive, negative-control, behavioral `globSource`, Week 1 adoption, and 9-script solo/paired replay suites in `tests/verify-agent-notes.test.mjs`, `tests/verify-governance-tree.test.mjs`, `tests/docs-context.test.mjs`, `tests/verify-md-links.test.mjs`, and `tests/contracts.test.mjs`.
