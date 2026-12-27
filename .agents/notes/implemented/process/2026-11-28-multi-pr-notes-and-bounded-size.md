# Agent Note: Keep multi-PR proposals in proposed/ and enforce note hard caps through glob budgets

Status: implemented
Touches: skills/sustainable-engineering/scripts/verify-agent-notes.mjs, skills/sustainable-engineering/references/agent-notes.md, .github/doc-budgets.manifest.json, tests/verify-agent-notes.test.mjs

## Problem

Projects that ship large architectural changes across many small PRs misread "move `proposed/` to `implemented/` in the implementing change" as requiring one note per PR or a partial-lifecycle folder, leaving half-shipped proposals ambiguous and spawning repetitive per-PR notes. Separately, a live note that doubles as an audit log or task tracker can grow to tens of kilobytes, burying the actual decision rationale. Adding a standalone `--max-words` hard cap to `verify-agent-notes.mjs` would overlap with `verify-doc-budgets.mjs` and conflict with `--base` immutability on frozen `archived/` and `rejected/` notes.

## Decision

- `references/agent-notes.md`, `templates/agent-notes-README.md`, and `SKILL.md` state that a note tracks one decision, not one PR: a multi-PR proposal remains in `proposed/` until its stated scope ships, each merged slice updates current-state `docs/`, and slices open a separate `implemented/` note only for independent lasting decisions. Checklists, PR tables, and running logs stay in the issue tracker.
- `verify-agent-notes.mjs` adds an optional, non-blocking `--warn-words <n>` flag that warns on stderr (exit 0) when a live note under `proposed/` or `implemented/` (including translations, counting the whole file with CJK-aware word counting) exceeds `<n>` words, skipping frozen `archived/` and `rejected/` notes.
- Hard word caps on live notes are enforced through one mechanism: glob ceilings in `verify-doc-budgets.mjs` (such as `.agents/notes/{proposed,implemented}/**/*.md`), which natively support exact temporary exceptions for legacy brownfield notes and `--base` monotonicity without touching frozen archives.

## Alternatives considered

- **Add a fifth lifecycle folder or `Status: partial` / Epic ID metadata.** Rejected: duplicates task-tracker state in Git, adds parser ceremony, and creates bookkeeping edits on every small PR.
- **Add `--max-words <n>` to `verify-agent-notes.mjs` alongside `verify-doc-budgets.mjs`.** Rejected: duplicates word-ceiling policy without per-file brownfield exceptions or `--base` monotonicity, and creates a deadlock if applied to frozen `archived/` or `rejected/` notes.

## Consequences

- Existing repositories upgrade with zero breaking changes because `--warn-words` is opt-in and non-blocking.
- Repositories with legacy oversized notes can adopt a live-note glob cap immediately while pinning the legacy file at its measured word count in `doc-budgets.manifest.json`.
- `tests/verify-agent-notes.test.mjs` covers the multi-PR proposal lifecycle regression and `--warn-words` positive and negative cases.
