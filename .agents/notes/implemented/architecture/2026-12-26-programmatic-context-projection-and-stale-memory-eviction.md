# Agent Note: Project bounded task context from repository artifacts and evict stale memory in CI

Status: implemented
Touches: skills/sustainable-engineering/**, skills/doc-stewardship/**, tests/**, .github/**, AGENTS.md

## Problem

Finite-context coding agents degrade even when individual Markdown files stay within word ceilings. Three structural gaps remain: (1) stale file paths, flags, and script commands inside `AGENTS.md` or `docs/` carry instruction-hierarchy privilege and can override working, tested code; (2) keyword `rg` over a growing `.agents/notes/` tree misses vocabulary-mismatched constraints while superseded decisions remain in `implemented/` as rival values competing for attention; and (3) file-level ownership routing pulls whole multi-thousand-word documents (such as full bilingual READMEs) without counting the combined task working set or naming coupled edit contracts.

## Decision

Keep all state inside the Git repository and project bounded, verified context slices through standalone zero-dependency scripts (zero external sidecar memory):

1. **Referential-rot gate and code-precedence circuit breaker (`sustainable-engineering` v1.5.0):** `verify-governance-tree.mjs` statically verifies concrete multi-segment file/directory/glob references, `node <script>` targets and `--flags`, and `npm/pnpm/yarn run <script>` entries inside `AGENTS.md` (plus explicit `--check-refs` Markdown targets, skipping historical note/postmortem trees on globs). `templates/AGENTS.md` removes the low-signal directory-tree overview, adds the rule that live tested code overrides stale prose (reporting every conflict explicitly), and uses direct negative guardrails instead of `if`-conditionals.
2. **Decentralized note projection and mandatory supersession eviction (`verify-agent-notes.mjs` v1.5.0):** Optional `Touches: <glob,...>` and `Supersedes: <yyyy-mm-dd-topic.md,...>` header fields keep parallel branches index-free. `--for-paths` and `--for-base` deterministically project active `proposed/`, `implemented/`, and `rejected/` notes matching touched paths. Once an `implemented/` or `archived/` note declares `Supersedes: X`, CI fails until `X` moves to `archived/` with `Archived: yyyy-mm-dd`.
3. **Section-sliced and budgeted coupled working sets (`doc-stewardship` v1.3.0):** `docs-context.mjs` accepts `doc.md#anchor` section targets (verifying anchors and counting only section words and line spans), `owners[].coupled` whole-file contract targets, and CJK-aware working-set budgets (`maxContextWords` / `--max-context-words`). `stewardship-workflows.md` prescribes itemized delta doc updates rather than monolithic whole-file rewrites.

## Alternatives considered

- **Store multi-session progress and memory in an external sidecar store or `TMPDIR` handoff database.** Rejected: bypasses Git review and CI gates, drifts across commits into another source of stale instructions, and breaks single-repository truth; multi-PR work already tracks active `Acceptance criteria` and rejected options inside `.agents/notes/proposed/`.
- **Use LLM-generated trajectory/document compaction summaries or token/line code pruners.** Rejected: lossy LLM summaries drop most structured details and mask failing trajectories, line-pruned code breaks exact patch application, and mid-session prompt rewrites invalidate KV prefix caches.
- **Add a central `.agents/notes/INDEX.md` mapping paths to notes.** Rejected: serializes parallel branches on one file; in-note `Touches:` and `Supersedes:` headers remain conflict-free while supporting deterministic queries.

## Consequences

- Coding and review sessions run one command to project active decisions, coupled contracts, and section-sliced docs within a budgeted working set.
- Obsolete decisions leave `implemented/` in the same change that supersedes them, removing rival instructions from active context.
- Repository dogfooding updates `.agents/notes/implemented/**` with `Touches:` headers, tightens `.github/docs-ownership.manifest.json` with section anchors and `maxContextWords`, and runs referential-rot checks on `AGENTS.md` in CI.
- Verified by parallel positive and negative-control suites in `tests/verify-agent-notes.test.mjs`, `tests/verify-governance-tree.test.mjs`, `tests/docs-context.test.mjs`, and `tests/contracts.test.mjs`.
