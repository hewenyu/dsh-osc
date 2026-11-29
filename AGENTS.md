# AGENTS.md

This repository publishes two independent Agent Skills: `sustainable-engineering` (core governance) and `doc-stewardship` (optional small-model documentation steward). Read [sustainable-engineering/SKILL.md](skills/sustainable-engineering/SKILL.md) before changing anything under `skills/`.

## Layout

```
skills/
  sustainable-engineering/   core governance skill (SKILL.md, 7 references, 13 templates, 4 scripts)
  doc-stewardship/           independent companion skill (SKILL.md, 2 references, 1 template, docs-context.mjs)
tests/                       script tests: passing cases and negative controls
.agents/notes/               decision records for this repository
.github/                     CI and this repository's word-budget manifest
.claude-plugin/              Claude Code marketplace entries (one plugin per skill)
```

## Commands

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs
```

## Conventions

- **Entry word budgets per skill:** `skills/sustainable-engineering/SKILL.md` stays between 900 and 1,500 words; `skills/doc-stewardship/SKILL.md` stays between 500 and 800 words ([rationale](.agents/notes/implemented/architecture/2026-11-28-independent-core-and-doc-stewardship-skills.md)). Depth goes into one `references/` file.
- **Independent skill installation.** Never link across sibling skill directories (`../sustainable-engineering` or `../doc-stewardship`) or share runtime script imports. Each skill under `skills/` must run when copied alone.
- **One home per fact across references.** Search before adding; link instead of restating.
- **Stack-agnostic.** Examples use more than one language; cite [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) as provenance, never as a requirement.
- **Scripts are standalone** `.mjs` files using only `node:` built-ins, Node.js 18+, with `--help`, `--version`, and exit codes 0 ok, 1 violation, 2 usage ([rationale](.agents/notes/implemented/architecture/2026-11-23-standalone-zero-dependency-scripts.md)).
- **Every script change adds passing and negative-control tests** in `tests/scripts.test.mjs`, run in a temporary directory removed on teardown.
- **Templates must pass the scripts.** Keep note templates, budget manifest, ratchet config, and ownership manifest valid.
- **`README.md` (Chinese) and `README.en.md` (English) stay aligned** on install paths and core claims.
- **Prose rules** from [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) apply: current state, exact names, no reasoning transcripts.

## Editing these instructions

`CLAUDE.md` imports this file (`@AGENTS.md`); edit `AGENTS.md` ([rationale](.agents/notes/implemented/process/2026-11-26-claude-md-import-over-symlink.md)).
