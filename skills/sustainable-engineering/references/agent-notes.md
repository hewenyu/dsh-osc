# Agent Notes: decision memory

An Agent Note records one decision: the problem, what was chosen, what was rejected and why, and what it costs. Without it, a new session reconstructs intent from code and re-proposes rejected options.

## When to write one

Write or update a note in the same change only for lasting rationale that code, tests, and `docs/` do not explain.

| Non-trivial: write or update a note | Trivial: no note |
|---|---|
| New capability, module, dependency, or public interface | Typos, formatting, renames with no behavior change |
| Data format, wire protocol, persistence, or migration | A local bug fix whose cause is evident from the diff |
| Choosing between genuine alternatives | Local UI or copy tweaks |
| Rejecting a tempting proposal | Version bumps that change nothing observable |
| New gate, workflow, or policy | Work that follows an existing note's decision |
| An agent repeatedly "corrects" the same thing the wrong way | |

DeepSeek Harness wrote `2026-07-26-dependencies-over-hand-rolling.md` because agents kept hand-rolling libraries under an imagined "no dependencies" rule; one note with rejected alternatives ended it.

Updating the owning note satisfies the rule. Never create a second note for the same decision.

## Layout: the path is the index

```
.agents/notes/
  README.md                      format and rules (template: templates/agent-notes-README.md)
  proposed/{class}/yyyy-mm-dd-topic.md
  implemented/{class}/yyyy-mm-dd-topic.md
  rejected/{class}/yyyy-mm-dd-topic.md
  archived/{class}/yyyy-mm-dd-topic.md
```

- **Lifecycle** is the top folder; notes move as status changes. Chosen designs (with what they beat) live in `implemented/`. Standalone `rejected/` notes record declined proposals when the status quo stayed; never write both for one decision.
- **Class** is a closed set: `feature`, `bug-fix`, `simplification`, `architecture` (shipped source structure), `process` (tooling and policy), `testing`. `refactor` is absent: "does observable behavior change?" sorts it. Fixes introducing a new seam or owner are `architecture`; `bug-fix` stays inside existing structure.
- **Date** is the initial proposal date and never changes on move. For older decisions whose date Git cannot recover, use today's date and note the reconstruction in `## Problem`.
- **Title** names the chosen option and the one it beat ("SQLite, not Redis, for local job state"), so a search for either finds it.
- **No `INDEX.md`.** A central index duplicates what paths already encode, and every branch that adds a note edits the same file, so parallel branches and parallel agents conflict on it. Browse the folders, or `grep -r` / `rg`.
- Cross-references are relative Markdown links, never prose like "see the caching note", so a link checker can verify them.

## Format

Line 1 is `# Agent Note: <title>`, line 2 blank, line 3 the status, then optional header lines before the blank line preceding `## Problem`:

- `Touches: <glob, ...>` — repository-relative paths/globs governed by this decision.
- `Supersedes: <yyyy-mm-dd-topic.md, ...>` — primary note filenames replaced by this decision.

Headings, Status, and header keys stay in English; section bodies may use any language. Every required section needs visible content (HTML comments or bare `TODO`/`TBD` fail).

| Lifecycle | Status line | Required sections |
|---|---|---|
| proposed | `Status: proposed` | Problem, Proposal, Alternatives considered, Acceptance criteria, Risks |
| implemented | `Status: implemented` | Problem, Decision, Alternatives considered, Consequences |
| rejected | `Status: rejected — <one-line reason>` | Problem, Proposal, Alternatives considered |
| archived | `Status: implemented` + `Archived: yyyy-mm-dd` | as implemented, frozen |

Templates: [proposed](../templates/agent-note-proposed.md), [implemented](../templates/agent-note-implemented.md), [rejected](../templates/agent-note-rejected.md). [`verify-agent-notes.mjs`](../scripts/verify-agent-notes.mjs) enforces layout, metadata, supersession eviction, and cycles.

### Alternatives considered is mandatory

Each genuine alternative gets one bold-led line stating why it lost. Never invent alternatives: if none existed, record the status quo and why it fell short.

### Status lines carry no dates

The filename holds the proposal date; Git holds the rest. Only `rejected` carries verdict text.

## Lifecycle transitions

| Transition | What changes |
|---|---|
| proposed → implemented | Move file. Set `Status: implemented`. Rewrite `## Proposal` as present-tense `## Decision`. Fold criteria/risks into `## Consequences` or `## Verification`. Delete plans. |
| proposed → rejected | Move file. Add reason to Status. Change nothing else (`--base` freezes edits). |
| implemented, facts drift | Update paths, names, and defaults in place; no change-history paragraphs. Do not use `Supersedes:` for local fact drift. |
| implemented, reversed | Full decision replacement only: write a new note with `Supersedes: <old-file>`, cross-link both, and move the old note to `archived/` in the same change. When scope merely narrows and old paths remain valid, narrow `Touches:` in place instead. |
| implemented → archived | When complete and inactive: move unchanged, add `Archived: yyyy-mm-dd` on line 4, freeze (`--base`; `--allow-frozen-change` waives under reviewed override PRs). |
| rejected, obsolete | Delete it once the mistake is no longer tempting. |

Plan language (`## Plan`, `## Migration plan`, `## Acceptance criteria`) in shipped notes fails verification.

### Multi-PR decisions and bounded size

One note records one decision, not a PR log. Keep multi-PR work in `proposed/` until its acceptance criteria ship, updating `docs/` per merged slice. Track checklists in the issue tracker. Bound growth with `--warn-words <n>` on live notes and glob ceilings in [`verify-doc-budgets.mjs`](../scripts/verify-doc-budgets.mjs).

### Consolidation and filename collisions

Merge a superseded implemented note only when the owner keeps every unique rationale, alternative, consequence, and verification, and inbound links are repaired. Pick distinct filenames for new notes; to migrate a legacy collision, rename the active note and update inbound links, `Supersedes:`, and manifests together (use a reviewed `--base <ref> --allow-frozen-change` PR only if renaming a frozen record).

## Progressive reading strategy (L0–L3)

- **L0:** standing root/subtree `AGENTS.md`.
- **L1:** task-direct contracts, `coupled` files, and `#anchor` doc slices.
- **L2:** `verify-agent-notes.mjs --for-paths <path>...` (or `--for-base <ref>`) lightweight metadata (title, authority tag, `matchedTouches`, core/full cost). A hit is not a mandatory full read: `implemented/` is active, `proposed/` is unshipped, and `rejected/` is declined.
- **L3:** read `#decision` (`implemented/`) or `#proposal` (`proposed/`/`rejected/`) plus `#alternatives-considered` first. Expand `## Problem` when scope or assumptions are unclear, and `## Consequences` for operational trade-offs or follow-up obligations; never auto-load raw `--json`, every candidate's core slice, or full `archived/` history by default.

## Workflow inside a change

1. Project L2 candidates first (fall back to `rg -l -i "<term>" .agents/notes/{implemented,rejected,proposed} | xargs head -n 3` for untagged notes). Never re-propose a rejected option without stronger evidence. Answer "why" from notes and commits, never by guessing.
2. Open a `proposed/` note for substantial work (with `Touches:`, plus `Supersedes:` only when replacing an active decision).
3. Move it to `implemented/` in present tense once shipped, evicting any superseded note to `archived/`, and link it from the owning `AGENTS.md` rule or README.

## Provenance

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) `.agents/notes/` conventions and `scripts/verify-agent-note-format.ts`, complemented by rationale-from-record rules from [pstack](https://github.com/cursor/plugins/tree/main/pstack).
