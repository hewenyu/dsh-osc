# AGENTS.md

This repository publishes four independent Agent Skills, each backed by standalone zero-dependency Node.js 24+ checks (9 scripts total): `sustainable-engineering` (core governance), `doc-stewardship` (small-model doc steward), `unslop` (plain briefings, anti-calque prose, and diff comment/suppression hygiene), and `adversarial-review` (read-only breaker and proof harness). Read [sustainable-engineering/SKILL.md](skills/sustainable-engineering/SKILL.md) before changing anything under `skills/`.

## Layout

```
skills/
  sustainable-engineering/   core governance (SKILL.md, 7 references, 13 templates, 6 scripts)
  doc-stewardship/           companion (SKILL.md, 2 references, 1 template, docs-context.mjs)
  unslop/                    companion (SKILL.md, 3 references, verify-diff-hygiene.mjs)
  adversarial-review/        companion (SKILL.md, 2 references, verify-review-proof.mjs)
tests/                       parallel per-tool test suites, contracts, and isolation tests
.agents/notes/               decision records for this repository
.github/                     CI, word-budget manifest, and docs-ownership manifest
.claude-plugin/              Claude Code marketplace entries (one plugin per skill)
```

## Commands

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --warn-words 900
node skills/sustainable-engineering/scripts/verify-governance-tree.mjs --bilingual README.md:README.en.md
node skills/doc-stewardship/scripts/docs-context.mjs --manifest .github/docs-ownership.manifest.json --check
node skills/unslop/scripts/verify-diff-hygiene.mjs --base master
```

## Conventions

- **Code and tests override stale prose.** When docs or instructions disagree with live tested code, follow the code and passing tests and report each conflict explicitly; never rewrite working code to match stale prose.
- **Entry word budgets per skill:** `skills/sustainable-engineering/SKILL.md` stays between 900 and 1,500 words; each companion `SKILL.md` (`doc-stewardship`, `unslop`, `adversarial-review`) stays between 500 and 800 words ([two-skill baseline](.agents/notes/implemented/architecture/2026-11-28-independent-core-and-doc-stewardship-skills.md), [four-skill expansion](.agents/notes/implemented/architecture/2026-12-02-unslop-and-adversarial-review-skills.md)). Depth goes into one `references/` file.
- **Independent skill installation.** Never link across sibling skill directories (`../<other-skill>`) or share runtime script imports. Every skill under `skills/` must work when copied alone.
- **One home per fact across references.** Search before adding; link instead of restating.
- **Stack-agnostic.** Examples use more than one language; cite [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) as provenance, never as requirements.
- **Scripts are standalone** `.mjs` files using only `node:` built-ins, Node.js 24+, with `--help`, `--version`, and exit codes 0 ok, 1 violation, 2 usage ([rationale](.agents/notes/implemented/architecture/2026-11-23-standalone-zero-dependency-scripts.md), [code-first gates](.agents/notes/implemented/architecture/2026-12-25-code-first-verification-gates.md)). `globSource` stays byte-identical across all seven glob-using scripts.
- **Every script change adds passing and negative-control tests** in its own `tests/*.test.mjs` file, run in a temporary directory removed on teardown.
- **Templates must pass the scripts.** Keep note templates, budget manifest, ratchet config, and ownership manifest valid.
- **`README.md` (Chinese) and `README.en.md` (English) stay aligned** on headings, relative links, install paths, and core claims (`verify-governance-tree.mjs --bilingual`).
- **Idiomatic domain terms, never dictionary calques.** Keep code symbols, flags, and error codes literal; in Chinese prose, use native engineering terms (e.g., software `fixture` → 测试数据/预设环境, not "夹具"; `artifact` → 产物, not "工件"; [rationale](.agents/notes/implemented/architecture/2026-12-21-plain-language-in-existing-skills.md)).
- **Lead human replies with plain outcomes.** State what changed, who is affected under what condition, and the next step or decision in 1–3 plain sentences first; place `file:line`, commands, and raw evidence underneath.
- **Prose rules** from [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) apply: default no comments, current state, exact names, no reasoning transcripts or AI filler.

## Editing these instructions

`CLAUDE.md` imports this file (`@AGENTS.md`); edit `AGENTS.md` ([rationale](.agents/notes/implemented/process/2026-11-26-claude-md-import-over-symlink.md)).
