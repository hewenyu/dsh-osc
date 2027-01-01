---
name: unslop
description: >-
  Use to explain technical changes or decisions in plain human language ("说人话"), remove
  machine-translated calques and stiff translationese ("信达雅", "去机翻味") from docs or pasted
  text, or clean a PR before review by stripping unnecessary code comments, routing contracts to
  docs/ and rationale to notes, auditing lint/type suppressions, and cutting AI prose filler.
  Independently installable skill.
---

# Unslop: Plain Language, Comment Routing, and Prose Hygiene

Make technical communication immediately understandable to humans while keeping code free of dead-weight commentary and documentation free of AI filler or machine-translation calques.

## Deliverable and permission gate

Classify the request **before** reading diffs or touching files:

1. **Reply-only explanation, briefing, or pasted-text rewrite:** stay strictly read-only. Load [plain-and-idiomatic.md](references/plain-and-idiomatic.md), reply directly, run no diff/audit, edit no files, and claim no unrun checks. When executing tools, confirm cleanliness with `verify-diff-hygiene.mjs --snapshot` / `--verify-clean` in a temp path outside `--root`.
2. **Named document edit:** edit **only** those files using Pass 2 and [plain-and-idiomatic.md](references/plain-and-idiomatic.md), honoring ancestor `AGENTS.md`, then run link/budget checks.
3. **Code or PR cleanup:** inspect named files or `merge-base <base> HEAD` through the working tree, read ancestor `AGENTS.md`, run Pass 1 and Pass 2 in scope, and preserve intentional safety checks.

## Pass 1: delete comments, keep only toolchain directives

Run [`scripts/verify-diff-hygiene.mjs`](scripts/verify-diff-hygiene.mjs) first instead of hunting comments by prompt. It scans every code file in the repository by default:

```sh
node scripts/verify-diff-hygiene.mjs --json            # whole repository
node scripts/verify-diff-hygiene.mjs --base <ref>      # or only lines added since <ref>
```

Comments dilute an agent's attention and drift from the code they describe, so **delete every comment**. A comment survives only when the toolchain itself parses it: `//go:embed`, `//go:generate`, `//go:build`, `prettier-ignore`, `# fmt: off`, `# -*- coding:`, `/// <reference>`, `@__PURE__`, `# pragma: no cover`, Ruby magic comments, the shebang, and the release version header. Pass `--allow <regex>` for a project-specific directive the default list misses.

Two cases stay blocking:

- `@ts-ignore` always fails; fix the boundary type instead.
- A suppression directive that silences a check — `@ts-expect-error`, `@ts-nocheck`, `eslint-disable*`, `# type: ignore`, `# noqa`, `//nolint`, `#[allow(...)]` — must be deleted, or kept only with an exact rule name and a concrete reason.

Route whatever the comment carried: module and public contracts to the owning `docs/` or module `README.md`, rationale and rejected options to `.agents/notes/`, invariants into types, runtime checks, real-entry tests, or a ratchet, and task markers into the issue tracker. Markdown is out of scope; the check never reads it. On a large legacy repository, run `--base <ref>` first to stop new comments while the backlog shrinks.

## Pass 2: prose unslop, plain briefings, and idiomatic localization

Apply [prose-unslop.md](references/prose-unslop.md) and [plain-and-idiomatic.md](references/plain-and-idiomatic.md):

- **Lead with plain cause-and-effect** (what changed, who is affected, next step) before `file:line` and command output.
- **Use idiomatic domain terms over dictionary calques** (software `fixture` → test data/setup, not `"夹具"`; keep symbols like `pytest.fixture` literal). Cut AI filler and vague metaphors.
- Keep **one Diátaxis mode per document** (Reference, How-to, Explanation, or Tutorial).

## Verify and report

Re-run affected tests, typechecks, linters, link/budget checks, and `verify-diff-hygiene.mjs`. Report only commands actually run plus comments deleted, symbols reshaped, contracts/notes relocated, constraints encoded (or open), and suppressions removed.

## References

| Load | When |
|---|---|
| [plain-and-idiomatic.md](references/plain-and-idiomatic.md) | Plain human briefings or anti-calque localized technical prose |
| [comment-hygiene.md](references/comment-hygiene.md) | Triage workflows, constraint encoding, or fresh comment-audit passes |
| [prose-unslop.md](references/prose-unslop.md) | Cutting AI tells, Diátaxis modes, and tightening PR/doc prose |
