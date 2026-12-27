# Agent Note: Exclude only named skill template subtrees by default in verify-md-links

Status: implemented
Touches: skills/sustainable-engineering/scripts/verify-md-links.mjs, tests/verify-md-links.test.mjs

## Problem

Starter templates in `skills/sustainable-engineering/templates/` (such as `AGENTS.md` and `docs-AGENTS.md`) contain destination-relative placeholder links like `docs/architecture.md` and `.agents/notes/README.md` that resolve only after a user copies them to the repository root or `docs/`. When a downstream repository vendors this skill under `.agents/skills/sustainable-engineering/` and runs `node scripts/governance/verify-md-links.mjs` without flags (as `templates/github-actions-governance.yml` does), the check fails with seven false-positive broken links inside the vendored templates.

## Decision

`verify-md-links.mjs` applies one narrow named default exclusion: `**/skills/sustainable-engineering/templates/**`. It prints the count of default-excluded files in its summary line, adds `--no-default-excludes` to opt out, and applies exclusions only to scanned source files (inbound links targeting template files still resolve). Zero scanned files after default exclusions remains exit 2 unless `--allow-empty` is passed.

## Alternatives considered

- **Exclude `**/templates/**` or `**/skills/*/templates/**` by default.** Rejected: silently skips a repository's own `docs/templates/` or unrelated third-party skill templates that may contain real broken links.
- **Keep exclusions entirely explicit via `--exclude`.** Rejected: breaks the out-of-the-box CI command in `templates/github-actions-governance.yml` for every downstream repository that vendors the skill into `.agents/skills/` or `.claude/skills/`.
- **Add an inline `<!-- verify-md-links: ignore-file -->` marker inside templates.** Rejected: users copy `templates/AGENTS.md` to their repository root; leaving the comment behind would silently disable link checking on root `AGENTS.md`.

## Consequences

- Running bare `verify-md-links.mjs` passes in both this repository and downstream repositories that vendor `sustainable-engineering` under `skills/`, `.agents/skills/`, or `.claude/skills/`.
- Copying a template to the repository root (`AGENTS.md`) or `docs/AGENTS.md` immediately restores full link checking on the copied file.
- If a future companion skill ships Markdown templates with destination-relative links, its exact subtree must be added explicitly rather than relying on a wildcard.
