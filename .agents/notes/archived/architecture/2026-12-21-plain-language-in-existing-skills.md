# Agent Note: Integrate plain-human briefings and anti-calque localization into existing skills

Status: implemented
Archived: 2027-01-01
Touches: skills/unslop/SKILL.md, skills/unslop/references/**, skills/doc-stewardship/SKILL.md, skills/doc-stewardship/references/**, skills/sustainable-engineering/SKILL.md, skills/sustainable-engineering/templates/AGENTS.md, AGENTS.md

## Problem

Repositories maintained across multiple agents (Claude Code, Codex, Antigravity) suffer two recurring communication failures: (1) agents thinking in English pollute non-English docs and replies with dictionary sense-#1 calques (`fixture` → `"夹具"`, `artifact` → `"工件"`, `hygiene` → `"卫生"`, `surface` → `"表面"`, `harness` → `"线束"`) and stiff passive noun chains; and (2) status updates, PR reviews, and decision prompts open with internal symbols, commit SHAs, or abstract jargon before stating user or caller impact.

Addressing both requires choosing between adding a fifth standalone `plain-language` skill or upgrading the existing four-skill suite. Two structural constraints apply:

1. **Unloaded skills do not govern routine coding turns.** Most everyday coding and documentation sessions never invoke a prose skill, so anti-calque and plain-reply defaults only fire consistently when anchored in root `AGENTS.md`.
2. **Permission boundary inside `unslop`.** [2026-12-02-unslop-and-adversarial-review-skills.md](2026-12-02-unslop-and-adversarial-review-skills.md) classified `unslop` as a mutating pre-PR cleanup skill. Routing `"用人话解释这段改动"` or pasted-text rewrites to `unslop` without an upfront permission gate risks scanning unrelated working-tree diffs, spawning comment-audit subagents, or editing repository files when the user only asked for an explanation.

## Decision

Keep the four-skill topology and integrate plain-human briefings (**达**) and idiomatic anti-calque localization (**信达雅**) across standing templates and companion contracts:

1. **Standing defaults in root and doc templates (`sustainable-engineering`):** add two concise standing rules to `templates/AGENTS.md` (idiomatic domain terms over dictionary calques while keeping code symbols literal; 1–3 plain outcome sentences before `file:line` and command evidence), add first-mention concept explanation and parameter/negation accuracy checks plus an optional HTML-comment project-terminology table pattern to `templates/docs-AGENTS.md`, and note in `adoption-ladder.md` that existing repositories upgrading the suite must merge new root rules into their live `AGENTS.md`.
2. **Deliverable and permission gate plus dedicated reference in `unslop`:** prepend a mandatory three-way gate to `skills/unslop/SKILL.md` (`Reply-only explanation/rewrite` stays strictly read-only with zero `git diff`, Pass 1 audit, or file edits; `Named document edit` touches only named files; `Code or PR cleanup` runs Pass 1 and Pass 2 in scope) and add `skills/unslop/references/plain-and-idiomatic.md` covering two-layer progressive disclosure, cover tests, faithful certainty/identifier preservation, three-way cross-language term routing, software EN→ZH anti-calque examples with domain exceptions, and Chinese syntax de-Europeanization.
3. **Output alignment in `doc-stewardship` and `adversarial-review`:** have `doc-stewardship` replace calques only in touched paragraphs against local terminology (flagging uncertain domain terms for confirmation) and open handoffs with 1–2 plain sentences; have `adversarial-review` open reports with a 1–3 sentence plain verdict without promoting prose preferences into blocking code findings.

## Alternatives considered

- **Publish a fifth standalone `plain-language` (or `human-translator`) skill.** Rejected: routine coding sessions still emit `"夹具"` unless root `AGENTS.md` carries standing rules, while explicit prose prompts (`"把这段 PR 描述改成业务能看懂的自然中文"`) trigger both `unslop` and the fifth skill simultaneously and split prose rules across two homes, violating the anti-fragmentation rule in [2026-11-28-independent-core-and-doc-stewardship-skills.md](2026-11-28-independent-core-and-doc-stewardship-skills.md). Revisit a separate read-only briefing skill only if cross-repo stakeholder briefing workflows outgrow `unslop`'s 800-word entry budget.
- **Expand `unslop` triggers without a read-only deliverable gate.** Rejected: violates the read-only vs. mutating separation established in [2026-12-02-unslop-and-adversarial-review-skills.md](2026-12-02-unslop-and-adversarial-review-skills.md) whenever a caller asks only to explain a change or rewrite pasted text.
- **Add a regex banned-word script for calques (`"夹具"`, `"表面"`, `"卫生"`, `"墓碑"`).** Rejected: legitimate in hardware/manufacturing jigs, graphics, healthcare, LSM storage docs, and negative examples; context-blind word bans repeat the false-positive failure mode rejected in [2026-11-28-advisory-docs-context-routing.md](../../implemented/process/2026-11-28-advisory-docs-context-routing.md).
- **Add a 14th `terminology.md` starter template linked from `docs-AGENTS.md`.** Rejected: pre-wires dead links or empty boilerplate tables in projects without recurring term drift.

## Consequences

- New repositories adopting `templates/AGENTS.md` and existing repositories merging its two new standing rules prevent everyday calques and jargon-first replies without loading a skill on every turn.
- `unslop` safely handles both read-only human explanations/rewrites and mutating doc or PR cleanups while preserving zero cross-skill link coupling.
- `tests/contracts.test.mjs` verifies that every `skills/*/references/*.md` file is both budgeted in `.github/doc-budgets.manifest.json` and linked from its owning `SKILL.md`.
