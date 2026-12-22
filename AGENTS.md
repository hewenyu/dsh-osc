# AGENTS.md

This repository publishes four independent Agent Skills: `sustainable-engineering` (core governance), `doc-stewardship` (small-model documentation steward), `unslop` (plain briefings, anti-calque localization, and comment/prose hygiene), and `adversarial-review` (read-only breaker and blast-radius proof). Read [sustainable-engineering/SKILL.md](skills/sustainable-engineering/SKILL.md) before changing anything under `skills/`.

## Layout

```
skills/
  sustainable-engineering/   core governance skill (SKILL.md, 7 references, 13 templates, 4 scripts)
  doc-stewardship/           companion skill (SKILL.md, 2 references, 1 template, docs-context.mjs)
  unslop/                    companion skill (SKILL.md, 3 references: plain/idiomatic prose, comment routing & prose unslop)
  adversarial-review/        companion skill (SKILL.md, 2 references: interrogate & blast-radius proof)
tests/                       script and skill isolation tests: passing cases and negative controls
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

- **Entry word budgets per skill:** `skills/sustainable-engineering/SKILL.md` stays between 900 and 1,500 words; each companion `SKILL.md` (`doc-stewardship`, `unslop`, `adversarial-review`) stays between 500 and 800 words ([two-skill baseline](.agents/notes/implemented/architecture/2026-11-28-independent-core-and-doc-stewardship-skills.md), [four-skill expansion](.agents/notes/implemented/architecture/2026-12-02-unslop-and-adversarial-review-skills.md)). Depth goes into one `references/` file.
- **Independent skill installation.** Never link across sibling skill directories (`../<other-skill>`) or share runtime script imports. Every skill under `skills/` must work when copied alone.
- **One home per fact across references.** Search before adding; link instead of restating.
- **Stack-agnostic.** Examples use more than one language; cite [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) as provenance, never as requirements.
- **Scripts are standalone** `.mjs` files using only `node:` built-ins, Node.js 18+, with `--help`, `--version`, and exit codes 0 ok, 1 violation, 2 usage ([rationale](.agents/notes/implemented/architecture/2026-11-23-standalone-zero-dependency-scripts.md)).
- **Every script change adds passing and negative-control tests** in `tests/scripts.test.mjs`, run in a temporary directory removed on teardown.
- **Templates must pass the scripts.** Keep note templates, budget manifest, ratchet config, and ownership manifest valid.
- **`README.md` (Chinese) and `README.en.md` (English) stay aligned** on install paths and core claims.
- **Idiomatic domain terms, never dictionary calques.** Keep code symbols, flags, and error codes literal; in Chinese prose, use terms native engineers actually say in context (e.g., software `fixture` → 测试数据/预设环境, not "夹具"; `artifact` → 产物, not "工件"; [rationale](.agents/notes/implemented/architecture/2026-12-21-plain-language-in-existing-skills.md)).
- **Lead human replies with plain outcomes.** State what changed, who is affected under what condition, and the next step or decision in 1–3 plain sentences first; place `file:line`, commands, and raw evidence underneath.
- **Prose rules** from [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) apply: default no comments, current state, exact names, no reasoning transcripts or AI filler.

## Editing these instructions

`CLAUDE.md` imports this file (`@AGENTS.md`); edit `AGENTS.md` ([rationale](.agents/notes/implemented/process/2026-11-26-claude-md-import-over-symlink.md)).
