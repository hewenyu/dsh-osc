# Agent Note: Delete every source comment except toolchain directives

Status: implemented
Touches: skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs, skills/sustainable-engineering/references/comment-hygiene.md, tests/verify-diff-hygiene.test.mjs, .github/workflows/verify.yml

## Problem

Four-way routing kept five categories of comment alive — license headers, external quirks, formatter directives, public SDK docstrings, and one-line note links — and the check scanned only lines added since a base ref. Two costs followed. Every surviving comment still spends the attention an agent needs for the code itself, and a diff-scoped scan left the existing backlog in place forever: a repository could satisfy the gate while staying full of narration.

## Decision

1. **One rule: delete every comment except toolchain directives.** [`verify-diff-hygiene.mjs`](../../../../skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs) checks supported source files across the repository by default. Preserve [machine-readable directives](../../../../skills/sustainable-engineering/references/comment-hygiene.md) only where the tool recognizes them, such as the Go generated marker before the package clause. `--allow <regex>` extends the list for a house directive.
2. **Suppressions stay blocked unless explained.** `@ts-ignore` always fails. `@ts-expect-error`, `@ts-nocheck`, `eslint-disable*`, `# type: ignore`, `# noqa`, and `//nolint` fail unless they name an exact rule and a concrete reason. Rust `#[allow(...)]` is an attribute, so no comment can justify it and it always fails.
3. **Prose files are out of scope.** Markdown is never scanned: decisions belong in `docs/` and `.agents/notes/`, not in source comments.
4. **`--base` and `--files` remain as optional narrowing** for adopting the rule where a legacy backlog exists. CI runs the unfiltered whole-repository scan on every push and pull request.

## Alternatives considered

- **Keep the five-category allowlist and only widen the scan.** Rejected: a comment that survives still competes for attention with the code, and every allowlist category invites an argument about whether a given comment qualifies.
- **Keep license headers and public SDK docstrings.** Rejected: the repository's license lives in `LICENSE`, and a published contract belongs in the owning `docs/` file where a generator or review keeps it current; a docstring copy drifts silently. A project with a legal requirement restores its banner through `--allow`.
- **Freeze the legacy backlog with a ratchet instead of failing outright.** Rejected: this repository was cleaned in the same change, `--base` already provides an incremental path for adopters, and a baseline would let a repository look green while remaining full of narration.
- **Ship the strict rule behind an opt-in flag.** Rejected: a policy that must be requested is not a default, and the previous advisory tier (`--strict-warnings`) already let warning comments accumulate. With every comment blocking, that second severity tier has no members.

## Consequences

- [`tests/verify-diff-hygiene.test.mjs`](../../../../tests/verify-diff-hygiene.test.mjs) pins the allowlist, the suppression rules, whole-repository scanning, `--base`/`--files` narrowing, `--allow`, and the read-only snapshot guards.
- `verify-diff-hygiene.mjs` carries only its shebang and version header, so the check passes on its own source.
- This repository's ten scripts, two YAML templates, workflow, and test helper were stripped in the same change. The hook and CI template guidance that lived in template comments moved to [mechanical-enforcement.md](../../../../skills/sustainable-engineering/references/mechanical-enforcement.md).
- Cost: a project that wants a license banner or a house directive must pass `--allow`. Revisit if adopters routinely need more than a couple of extra patterns.
