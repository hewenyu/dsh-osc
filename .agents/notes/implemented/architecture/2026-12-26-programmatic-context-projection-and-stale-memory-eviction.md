# Agent Note: Project bounded task context from repository artifacts and evict stale memory in CI

Status: implemented
Touches: skills/sustainable-engineering/**, tests/**, .github/**, AGENTS.md

## Problem

Finite-context coding agents degrade even when individual Markdown files stay within word ceilings. Three structural gaps remain: (1) stale file paths, flags, and script commands inside `AGENTS.md` or `docs/` carry instruction-hierarchy privilege and can override working, tested code; (2) keyword `rg` over a growing `.agents/notes/` tree misses vocabulary-mismatched constraints while superseded decisions remain in `implemented/` as rival values competing for attention; and (3) file-level ownership routing pulls whole multi-thousand-word documents (such as full bilingual READMEs) without counting the combined task working set or naming coupled edit contracts.

## Decision

Keep all state inside the Git repository and project bounded, verified context slices through standalone zero-dependency scripts (zero external sidecar memory):

1. **Check references without running prose.** `verify-governance-tree.mjs` checks concrete paths, commands and statically declared flags. Warn on dynamic commands. Report conflicts between observed and intended behavior instead of treating one as automatically authoritative.
2. **Keep decisions searchable without a shared index.** `verify-agent-notes.mjs` uses `Touches:` to select candidate notes and report the range covering the decision or proposal and its alternatives. Require archiving a superseded decision when its successor takes effect.
3. **Count the combined reading set.** `docs-context.mjs` merges overlapping section ranges and includes coupled contracts. Use a byte guard for dense segments. A word budget is a deterministic proxy, not a token count. Keep historical candidates separate from current requirements. See [ownership routing](../../../../skills/sustainable-engineering/references/ownership-routing.md).

## Alternatives considered

- **Store multi-session progress and memory in an external sidecar store or `TMPDIR` handoff database.** Rejected: bypasses Git review and CI gates, drifts across commits into another source of stale instructions, and breaks single-repository truth; multi-PR work already tracks active `Acceptance criteria` and rejected options inside `.agents/notes/proposed/`.
- **Use LLM-generated trajectory/document compaction summaries or token/line code pruners.** Rejected: lossy LLM summaries drop most structured details and mask failing trajectories, line-pruned code breaks exact patch application, and mid-session prompt rewrites invalidate KV prefix caches.
- **Add a central `.agents/notes/INDEX.md` mapping paths to notes.** Rejected: serializes parallel branches on one file; in-note `Touches:` and `Supersedes:` headers remain conflict-free while supporting deterministic queries.

## Consequences

- The [ownership map](../../../../.github/docs-ownership.manifest.json) routes edits to relevant entry sections, bilingual tool tables and decision slices within one combined budget.
- Obsolete decisions leave `implemented/` in the same change that supersedes them, removing rival instructions from active context.
- [Contract tests](../../../../tests/contracts.test.mjs) exercise each tool alone, with its tests, with tests and the entry, and as part of a repository-wide change.
