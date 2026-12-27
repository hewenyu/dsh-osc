# AGENTS.md

This repository publishes five independent Agent Skills, each backed by standalone zero-dependency Node.js 24+ checks (10 scripts total): `sustainable-engineering` (core governance), `doc-stewardship` (small-model doc steward), `unslop` (plain briefings, anti-calque prose, and diff comment/suppression hygiene), `adversarial-review` (read-only breaker and proof harness), and `acceptance-gate` (pre-delivery matrix and 100%-coverage retrospective). `docs-context.mjs` routes area-specific doc-review context; before editing anything under `skills/` (including companion skills) for the first time in a session, also read [sustainable-engineering/SKILL.md](skills/sustainable-engineering/SKILL.md) once (deduplicate if already loaded).

## Layout

```
skills/
  sustainable-engineering/   core governance (SKILL.md, 7 references, 13 templates, 6 scripts)
  doc-stewardship/           companion (SKILL.md, 2 references, 1 template, docs-context.mjs)
  unslop/                    companion (SKILL.md, 3 references, verify-diff-hygiene.mjs)
  adversarial-review/        companion (SKILL.md, 2 references, verify-review-proof.mjs)
  acceptance-gate/           companion (SKILL.md, 2 references, verify-acceptance.mjs)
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

- **Observed vs. intended behavior.** Code and tests establish observed behavior; explicit requirements, acceptance criteria, and published contracts establish intended behavior. When they disagree, identify and report the discrepancy — do not silently discard requirements or change working code solely to match unverified prose.
- **Entry word budgets per skill:** `skills/sustainable-engineering/SKILL.md` 900–1,500 words; companions (`doc-stewardship`, `unslop`, `adversarial-review`, `acceptance-gate`) 500–800 words ([two-skill](.agents/notes/implemented/architecture/2026-11-28-independent-core-and-doc-stewardship-skills.md), [four-skill](.agents/notes/implemented/architecture/2026-12-02-unslop-and-adversarial-review-skills.md), [acceptance-gate](.agents/notes/implemented/architecture/2026-12-27-acceptance-gate-and-session-retrospective-skill.md)). Depth goes in `references/`.
- **Independent skill installation.** No sibling links (`../<other-skill>`) or shared runtime imports; each skill works when copied alone.
- **One home per fact across references.** Search before adding; link instead of restating.
- **Stack-agnostic.** Use multi-language examples; cite [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) as provenance only.
- **Standalone scripts:** `.mjs`, `node:` built-ins only, Node.js 24+, `--help`, `--version`, exits 0/1/2 ([rationale](.agents/notes/implemented/architecture/2026-11-23-standalone-zero-dependency-scripts.md), [code-first gates](.agents/notes/implemented/architecture/2026-12-25-code-first-verification-gates.md)). `globSource` stays byte-identical across all eight glob-using scripts.
- **Script tests:** every script change adds passing and negative-control tests in its own `tests/*.test.mjs`, using a temp dir removed on teardown.
- **Templates pass the scripts.** Keep note templates, budget manifest, ratchet config, and ownership manifest valid.
- **Bilingual README parity:** `README.md` and `README.en.md` align on headings, relative links, install paths, and claims (`verify-governance-tree.mjs --bilingual`).
- **Idiomatic domain terms, never dictionary calques.** Keep symbols, flags, and error codes literal; use native Chinese terms (`fixture` → 测试数据/预设环境, `artifact` → 产物; [rationale](.agents/notes/implemented/architecture/2026-12-21-plain-language-in-existing-skills.md)).
- **Lead human replies with plain outcomes:** what changed, who is affected, and next step in 1–3 sentences first; `file:line`, commands, and raw evidence below.
- **Prose rules** ([information-architecture.md](skills/sustainable-engineering/references/information-architecture.md)): default no comments, current state, exact names, no reasoning transcripts or AI filler.

## Editing these instructions

`CLAUDE.md` imports this file (`@AGENTS.md`); edit `AGENTS.md` ([rationale](.agents/notes/implemented/process/2026-11-26-claude-md-import-over-symlink.md)).
