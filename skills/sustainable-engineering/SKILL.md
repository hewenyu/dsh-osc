---
name: sustainable-engineering
description: Use when a repository changed by humans and AI agents must stay maintainable for years. Covers bootstrapping AGENTS.md, docs/, and .agents/notes/ in a new or messy repo; recording design decisions with rejected alternatives; adding word budgets, ratchet baselines, and CI gates; shipping a non-trivial feature or refactor without adding entropy; reviewing a PR or auditing repo health for decay; and turning an escaped bug into a permanent guardrail. Works with any language or stack.
---

# Sustainable Engineering

Keep a long-lived repository maintainable across many human and agent sessions. The method separates current facts from rationale, gives each fact one home, keeps standing instructions small, and turns recurring lessons into executed checks. Adapted from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) without stack assumptions.

## Why repositories collapse

1. A new session lacks past context, so it infers intent from code.
2. It optimizes locally, bypassing conventions it cannot see.
3. Unaware of failed approaches, it reintroduces them.
4. Each patch adds a branch, copy, or global; nobody dares refactor; the next session infers worse intent from worse code.

The loop breaks only when context lives in a place every session reads and violations fail an executed check. Checks enforce what is mechanically checkable; architecture boundaries and test strength still rely on review and project-specific gates.

## The model

| Home | Holds | Never holds |
|---|---|---|
| `AGENTS.md` (root and subtrees; `CLAUDE.md` imports `@AGENTS.md`) | Standing orders, one to three lines each, each linking its home | Stories, examples, procedures, restated detail |
| `docs/` | How the system works now: architecture, module contracts, guidelines, cookbooks, postmortems | History, rationale, plans, status annotations |
| `.agents/notes/{lifecycle}/{class}/yyyy-mm-dd-topic.md` | Why a decision was made, and what was rejected | Current-state reference |
| Checks (scripts, linters, tests, CI) | Every rule that can be checked mechanically | Rules nobody runs |

Tests guard the present. Notes guard the future. Postmortems turn each escape into both.

## Rules

1. **One home per fact.** Search before writing; link instead of copying ([details](references/information-architecture.md)).
2. **Current facts in `docs/` (outside `postmortem/` and changelogs); why in notes.** Strip history phrases and plans from live docs.
3. **Write an Agent Note only for non-trivial decisions** (new capability, dependency, interface, format, process rule, or real trade-off; `verify-governance-tree.mjs --base` enforces notes on new direct deps; [threshold](references/agent-notes.md)).
4. **Every note has `## Alternatives considered`.** No central `INDEX.md`; the path is the index.
5. **Budget always-loaded text.** Relocate first, condense second, raise last with justification.
6. **Promote the second identical review comment to a check**, freezing legacy debt with a ratchet (`--base` blocks loosening; [details](references/mechanical-enforcement.md)).
7. **Prove every guard fails.** Break it, watch it go red, revert.
8. **Five defensive habits:** explicit correctness over timing; one source of truth; registered seams; change face equals review face; falsifiable real-entry evidence ([details](references/defensive-habits.md)).
9. **Released external formats are append-only; delete dead internal shims.** `verify-governance-tree.mjs --append-only` blocks edits and duplicate prefixes ([details](references/evolution-and-incidents.md)).
10. **Delete every comment; keep only toolchain directives.** `verify-diff-hygiene.mjs` scans each code file and fails on any comment the toolchain does not itself parse (`//go:embed`, formatter directives, shebang, version header); `--allow <regex>` extends the list. Reshape confusing code; encode warnings in types, tests, or ratchets; contracts in `docs/`, rationale in `.agents/notes/`. Explained suppressions survive; `@ts-ignore` never does. No AI filler or reasoning transcripts.

## Workflow A: bootstrap governance

Use when a repo lacks `AGENTS.md` or has a wall of rules. Put standing behavior in `AGENTS.md` because most sessions never load this skill.

1. Audit via [review-and-audit.md](references/review-and-audit.md). **Risk overrides rung:** active incidents run Workflow D now; active defect classes get a Day 1 ratchet.
2. Follow [adoption-ladder.md](references/adoption-ladder.md). Day 1: root [templates/AGENTS.md](templates/AGENTS.md), `CLAUDE.md` (`@AGENTS.md`), `.agents/notes/` ([README](templates/agent-notes-README.md)), and one high-risk note.
3. Brownfield: migrate incrementally — move rationale to notes, rewrite history as current state, link instead of duplicating, and `--init` a ratchet baseline.
4. Fill templates with verified facts; wire CI checks and prove each fails once.

## Workflow B: ship a non-trivial change without adding entropy

1. **Load context.** Read root and subtree `AGENTS.md`; when code/tests disagree with requirements, acceptance criteria, or published contracts, report the discrepancy instead of discarding either side. Query notes via `verify-agent-notes.mjs --for-paths <path>...` (L2 candidates: `proposed/` is unshipped; read `#decision`/`#alternatives-considered` before full notes), plus `rg -l -i "<term>" .agents/notes/{implemented,rejected,proposed} | xargs head -n 3` for untagged notes.
2. **Place cleanly.** Register new behavior at an existing extension point; give state one named owner. Open or update a note for new seams, format versions, or dependencies.
3. **Separate faces.** Land moves, renames, and formatting separately from behavior (`--check-change-face`).
4. **Evidence first.** Sharpen goals into observable entry-path outcomes; mock only network, clock, or model boundaries.
5. **Implement.** Prefer clear names and types over comments; after two failed fixes on one gate, question their shared premise.
6. **Update together:** module README or `docs/`, owning note (`proposed/` → `implemented/` when shipped; archive `Supersedes:` targets), and `AGENTS.md` if a standing rule changed.
7. **Verify narrowly, report honestly.** Run focused tests and gates. Prove guards reject invalid cases for the expected reason. Where `acceptance-gate` is installed, read the committed requirements before work, register new counterexamples and run the project gate before handoff. Report only commands actually run.

## Workflow C: review a change or audit a repository

1. Start fresh and read-only; map changed paths to `AGENTS.md`, guidelines, and notes before reading the diff.
2. Apply [review-and-audit.md](references/review-and-audit.md), trace beyond `grep`, and prove safety claims by running code.
3. Score the twelve health signals for audits, reporting command, grade, owning rule, and smallest rung.

## Workflow D: turn an escaped bug into a permanent guardrail

1. Reproduce and fix the root cause with a real-entry regression test; verify it fails with the bug restored.
2. For subtle systemic bugs, add `docs/postmortem/yyyy-mm-dd-slug.md` from [the template](templates/postmortem.md).
3. Add class-level guardrails at the highest effective layer (architecture, types, lint/ratchet, test, rule link) and prove each fails on the bug.
4. Update or supersede the owning note if a design decision changed.

## Tools

Zero-dependency Node.js (>= 24) scripts; `--help`, `--version`, exit `0` ok / `1` violation / `2` usage/config.

| Script | Enforces |
|---|---|
| [verify-doc-budgets.mjs](scripts/verify-doc-budgets.mjs) | CJK-aware word ceilings (exact & glob); `--base` guards ceilings |
| [verify-agent-notes.mjs](scripts/verify-agent-notes.mjs) | Layout, `Touches:`/`Supersedes:` eviction, L2 `--for-paths`/`--for-base`, `--warn-words`, `--base` freeze |
| [ratchet-baseline.mjs](scripts/ratchet-baseline.mjs) | Baseline (`line`/`match`), `--findings`, `--sarif`, `--base` guard, `--prune --carry-existing` |
| [verify-md-links.mjs](scripts/verify-md-links.mjs) | Relative Markdown links and heading anchors (skips starter templates) |
| [verify-governance-tree.mjs](scripts/verify-governance-tree.mjs) | Delegation, scoped ref checks (`--check-refs`), postmortems, `--append-only`, `--bilingual`, dep notes, `--check-change-face` |
| [sync-governance.mjs](scripts/sync-governance.mjs) | Version/SHA-256 drift (`--check`) and upgrade (`--apply`) for `scripts/governance/` |

Templates in [templates/](templates/). Optional companions: `doc-stewardship`, `unslop`, `adversarial-review`, `acceptance-gate`.

## References

| Load | When |
|---|---|
| [information-architecture.md](references/information-architecture.md) | `AGENTS.md`, `docs/`, prose rules, budgets |
| [agent-notes.md](references/agent-notes.md) | Writing, L0–L3 loading, or archiving notes |
| [mechanical-enforcement.md](references/mechanical-enforcement.md) | Gates, ratchets, hooks, CI, generators |
| [defensive-habits.md](references/defensive-habits.md) | Code structure, state, extension, tests |
| [evolution-and-incidents.md](references/evolution-and-incidents.md) | Format versioning, migrations, postmortems |
| [adoption-ladder.md](references/adoption-ladder.md) | Choosing governance rung |
| [review-and-audit.md](references/review-and-audit.md) | PR review or repo audit |
