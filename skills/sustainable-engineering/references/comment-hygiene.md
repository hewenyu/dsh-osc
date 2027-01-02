# Comment deletion, suppression triage, and constraint encoding

Delete source comments, handle lint and type suppressions, and convert warnings into structural guarantees. Preserve the standard Go `// Code generated … DO NOT EDIT.` marker before the package clause. Verify generated outputs through their generator rather than hand-editing them.

## Why every comment goes

A comment is a second copy of the code's intent: written once, read forever, and free to drift. It spends the attention an agent needs for the code itself, and it lets a reviewer accept a confusing function because a sentence excuses it. Delete it. When the fact behind a comment matters, give it a home that is checked or a shape that cannot drift.

## Toolchain allowlist

[`../scripts/verify-diff-hygiene.mjs`](../scripts/verify-diff-hygiene.mjs) scans every code file in the repository and fails on every comment except a directive the toolchain itself parses:

- **Build and codegen:** `//go:embed`, `//go:generate`, `//go:build`, `// +build`, `/// <reference ... />`, `@__PURE__` / `@__NO_SIDE_EFFECTS__`, `webpackChunkName` and its siblings, `#SBATCH` and other scheduler directives.
- **Formatter and tooling:** `prettier-ignore`, `biome-ignore`, `# fmt: off|on|skip`, `# yapf:`, `# isort:`, `# rubocop:disable`, `# yaml-language-server:`.
- **Coverage and typing:** `istanbul ignore`, `c8 ignore`, `v8 ignore`, `# pragma: no cover`, `# pyright: ignore`, `# mypy:`.
- **File-level markers:** the shebang, `# -*- coding: utf-8 -*-`, `# encoding:`, `# frozen_string_literal:`, `# typed:`, and the release version header read by `sync-governance.mjs`.

A project with its own directive passes `--allow <regex>`; the pattern matches the trimmed comment body. The default list stays deliberately small: an allowlist that grows to cover "useful" comments rebuilds the problem it exists to remove.

## Suppression triage

Two categories stay blocking regardless of the allowlist:

- `@ts-ignore` is never acceptable. Fix the boundary type, or use an explained `@ts-expect-error`.
- A suppression directive that silences a check must be deleted, or kept only with an exact rule name and a concrete reason. `isExplained*` in the script accepts `@ts-expect-error: <reason>`, `eslint-disable-next-line rule -- <reason>`, `# type: ignore[code]  # <reason>`, `# noqa: CODE`, and `//nolint:linter // <reason>`. A placeholder reason (`todo`, `fix`, `later`) fails.

Rust `#[allow(...)]` is an attribute, not a comment, so no comment can justify it: the check fails on every occurrence. Fix the warning.

Prefer a structural fix over any suppression: narrow the type, split the function, or make the invalid call unrepresentable.

## Encoding operational constraints

When a comment warns future readers not to break an invariant (`// do not reorder these fields`, `// must close stream before deleting temp dir`), deleting it silently would lose the constraint. Pick the **highest-leverage in-scope mechanism** first, then delete the comment:

| Level | Mechanism | Example |
|---|---|---|
| 1. Type / API shape | Make the invalid call unrepresentable | Accept a `VerifiedToken` newtype instead of `string`; return a scoped disposable (`using` / `with`) instead of a "remember to close" comment |
| 2. Runtime invariant | Fail fast at the boundary or constructor | Assert wire field order during schema initialization |
| 3. Behavior test | Real-entry regression test that fails if violated | Test that partial shutdown flushes records before removing temp files |
| 4. Lint / ratchet / CODEOWNERS | Static check naming the replacement, or owner gate | Ratchet banning raw `.kill(` outside the process supervisor; `CODEOWNERS` on auth schemas |

When no mechanism is reachable in scope, report an `ENCODE OPEN` item naming the invariant and the cheapest gate that would hold it.

## Fresh-context audit

The script catches what a regex can see. A comment can also carry a contract or a decision in prose the script only flags as a plain `comment`. Before deleting a flagged comment on a non-trivial change, read it and route it:

- **Module or public contract** → consolidate into the owning `docs/` file or module `README.md`.
- **Rationale or rejected options** → `.agents/notes/` when the repository keeps decision notes.
- **A surprising behavior in our own code** → reshape names, helpers, or types so the code says it, then delete the comment.
- **A warning about an external quirk** → a real-entry test or a ratchet, not a sentence.

Never shorten an alibi into a smaller comment, and never move function-by-function narration into `docs/`: that copy rots faster than the comment did.

## Provenance

Adapted from [Lauren Tan (`@poteto`) / pstack](https://github.com/cursor/plugins/tree/main/pstack) (`no-comments`, `comment-sicko`, and `encode-lessons-in-structure`, MIT).
