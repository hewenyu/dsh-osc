# Information architecture and context budgets

How to lay out the words in a repository so that every agent session starts with the right rules in context, finds each fact in exactly one place, and never loads a 5,000-word instruction file.

## The three homes

| Home | Answers | Audience | Changes when |
|---|---|---|---|
| `AGENTS.md` (root + subtrees) | "What must I always do here?" | Every session, automatically loaded | A standing rule is added or retired |
| `docs/` | "How does the system work now?" | Developers, users, agents doing a task | The code's behavior changes |
| `.agents/notes/` | "Why is it built this way, and what was rejected?" | Future maintainers, new agent sessions | A non-trivial decision is made or reversed |

Facts and rationale are separated because they decay differently. A current-state fact is wrong the moment code changes and must be edited in place. A rationale stays true about the moment it was decided; mixing it into `docs/` buries current facts under history, and omitting it lets the next agent re-propose the rejected option. See [agent-notes.md](agent-notes.md) for the rationale home.

## AGENTS.md hierarchy

- **Root `AGENTS.md`**: standing orders only, 1–3 lines each linking their home (orientation, commands, conventions, editing guide). Omit static directory-tree overviews: they bloat context without improving task success. Favor direct imperatives and negative guardrails over `if`-conditionals. Starter: [templates/AGENTS.md](../templates/AGENTS.md).
- **Subtree `AGENTS.md`** (`packages/AGENTS.md`, `docs/AGENTS.md`): directory-specific rules only; never repeat root rules. Tools walking only upward from startup need root pointers or glob-scoped `.agents/rules/*.md`.
- **Observed vs. intended behavior.** Code and tests establish observed behavior; explicit requirements, acceptance criteria, and published contracts establish intended behavior. When they disagree, identify and report the discrepancy rather than silently discarding requirements or rewriting working code to match unverified prose.
- **`CLAUDE.md` imports `@AGENTS.md`** at every level (one line). One source serves Claude Code, Codex, and Antigravity without symlinks. [`verify-governance-tree.mjs`](../scripts/verify-governance-tree.mjs) blocks missing siblings, symlinks, verbatim root copies, stale path/script/flag references (`AGENTS.md` by default; `--check-refs` for extra docs), and bilingual drift (`--bilingual`).
- **Dense rule format.** Bold lead clause, condition/exception, link: `**Shared state has one named owner.** No module-level singletons ([why](docs/defensive-patterns.md)).`

DeepSeek Harness keeps a ~2,000-word root file over a 50-package monorepo (~40 rules).

## One home per fact

Every fact has one owning document, chosen by its kind; everywhere else links to it. A starter tier table is in [templates/docs-AGENTS.md](../templates/docs-AGENTS.md). Placement rules that cover most cases:

- Standing order → root `AGENTS.md`, with a link to its rationale.
- How the system works now → `docs/architecture.md` or the owning module README.
- Why, and what was given up → an Agent Note.
- Step-by-step procedure → `docs/cookbook/`.
- Design rules independent of features → `docs/core-guidelines.md`, numbered (`G.1`, `B.3`) so reviews can cite them.
- Review rules per artifact, each with the defect it prevents → `docs/defensive-patterns.md` (see [defensive-habits.md](defensive-habits.md)).
- A bug's story → `docs/postmortem/` (see [evolution-and-incidents.md](evolution-and-incidents.md)).
- Anything a generator can produce from source (API tables, CLI help, config catalogs) → generated file with a freshness check, never hand-written (see [mechanical-enforcement.md](mechanical-enforcement.md)). Until a generator exists, delete a drifted hand-copied catalog and link the source file that owns it (the route table, the config schema).

A document describes its own subject in detail and its direct children only by purpose; lower-level detail is a link to the child's owner. Keep **one Diátaxis mode per document** — Reference (`architecture.md`, module contracts), How-to (`cookbook/`), Explanation (`.agents/notes/`, `postmortem/`), or Tutorial — splitting and linking rather than mixing modes. Duplicated rules drift: when two copies disagree, agents pick one at random.

## Prose and comment rules

Code is checked by compilers and tests; comments are checked by nothing, so stale comments actively mislead future agents:

- **Delete every comment; keep only toolchain directives.** `verify-diff-hygiene.mjs` fails on any comment the toolchain does not itself parse — `//go:embed`, formatter directives, the shebang, the release version header — and `--allow <regex>` extends that list. Route what the comment carried: (1) *explains confusing code* → reshape names, functions, or types and delete it (never dump function-by-function narration into `docs/`); (2) *warns "do not remove / call X first"* → encode into types, tests, or a ratchet ([mechanical-enforcement.md](mechanical-enforcement.md)); (3) *module or public contract* → `docs/` (report discrepancies against code/tests rather than guessing which side is right); (4) *why and rejected options* → `.agents/notes/`. An explained suppression may stay; `@ts-ignore` never does. Markdown is never scanned.
- **Current state only** outside postmortems, notes, and changelogs. Delete "previously", "now", "no longer", and status tags ("implemented!", "future: …").
- **Name the exact thing, in idiomatic language.** Keep functions, files, flags, and error codes literal; never use vague metaphors ("surface", "substrate", "landscape"), AI filler ("serves as", "not just X, but Y"), or literal dictionary calques in non-English docs (software `fixture` is test data/setup, not `"夹具"`). Put default language expectations in root `AGENTS.md`, and add a small terminology table in `docs/AGENTS.md` only for domain terms that repeatedly drift.
- **No reasoning transcripts.** Delete derivation narration, test walkthroughs, and review history.
- **Reserve emphasis** for the clause that changes behavior.

### Slop checklist

Run this against any document an agent produced:

1. Duplicated rule: search a distinctive phrase; keep one home, link the rest.
2. History outside its tier.
3. Status annotations.
4. Hand-restated catalogs, API docs, or file inventories.
5. Reasoning transcript or test walkthrough.
6. The same rationale repeated beside sibling functions.
7. Paragraph walls carrying several rules.
8. Emphasis inflation.
9. Plan language ("should", "will", migration steps) in a shipped decision record.

## Word budgets

Standing documents get hard word ceilings (deterministic size proxies, not exact LLM token counts) in a manifest ([template](../templates/doc-budgets.manifest.json)) checked by [`verify-doc-budgets.mjs`](../scripts/verify-doc-budgets.mjs). Use glob defaults (`**/AGENTS.md: 600`, `docs/**/*.md: 2500`, `.agents/notes/{proposed,implemented}/**/*.md: 1200`) so parallel branches adding docs or subtree rules avoid manifest conflicts; exact paths override globs, lowest glob wins. Reasonable ceilings: root `AGENTS.md` 1,200–2,000; subtree `AGENTS.md` 600; `architecture.md` 2,400. `--base` fails raised ceilings, removed entries, or looser exact overrides unless `--allow-ceiling-change` is passed.

When the check fails, in this order:

1. **Relocate** content that belongs in another tier; leave a one-line link.
2. **Split by contract** when a doc nears its ceiling while serving distinct owners or suffering concurrent edits; keep a thin parent overview and repair inbound links.
3. **Condense** content that belongs here.
4. **Raise** the ceiling only with a PR justification; never delete a required standing rule without relocating and linking it.

Keep roughly 5% headroom after any change so the next edit does not fail immediately. Ceilings are guardrails, not reduction targets.

## Provenance

Patterns from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): root and subtree `AGENTS.md`, the `CLAUDE.md` → `AGENTS.md` delegation (standardized here on `@AGENTS.md` import rather than a filesystem symlink), the tier table in `docs/AGENTS.md`, the slop checklist, and `scripts/verify-doc-budgets.ts`. The CJK-aware counting in this skill's script is an addition for Chinese and Japanese documentation.
