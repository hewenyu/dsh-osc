<div align="center">

# Sustainable Engineering

**Keep AI-assisted repositories maintainable for years without collapsing into slop.**

A stack-agnostic suite of five engineering governance Agent Skills for **Claude Code · Codex · Antigravity** and human teams<br/>
Distilled from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) · Zero-dependency scripts · Battle-tested across 3 agents

[![Verify](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml/badge.svg)](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933)](skills/sustainable-engineering/scripts/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-2ea44f)](skills/sustainable-engineering/scripts/)
[![Skill](https://img.shields.io/badge/Skill-sustainable--engineering-8A2BE2)](skills/sustainable-engineering/SKILL.md)

[简体中文](README.md) · **English**

[Quick Start](#-30-second-quick-start) · [Why Repos Collapse](#-why-vibe-coded-repos-collapse) · [Mechanical Checks](#-not-just-prompts-zero-dependency-checks) · [The Model](#-the-four-home-model) · [Adoption Ladder](#-progressive-adoption) · [Contributing](#-contributing)

</div>

---

## ⚡ 30-Second Quick Start

### 1. Install in one command

```sh
npx skills add hewenyu/dsh-osc          # Install into current project (recommended)
npx skills add hewenyu/dsh-osc -g       # Install globally
```

<details>
<summary>Other install methods: Claude Code Marketplace / Codex / Antigravity / Manual</summary>

**Claude Code Plugin Marketplace**

```text
/plugin marketplace add hewenyu/dsh-osc
/plugin install sustainable-engineering@dsh-osc   # Core governance (recommended base)
/plugin install doc-stewardship@dsh-osc           # Optional: small-model doc sync & path routing
/plugin install unslop@dsh-osc                    # Optional: plain briefings, anti-calque prose & comment cleanup
/plugin install adversarial-review@dsh-osc        # Optional: read-only breaker & blast-radius proof
/plugin install acceptance-gate@dsh-osc           # Optional: acceptance and session reconciliation
```

**Codex & Antigravity (direct clone)**

```sh
DEST=~/.agents/skills             # Codex user global; use ~/.gemini/config/skills for Antigravity
( set -e; TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git clone --depth 1 https://github.com/hewenyu/dsh-osc.git "$TMP"
  mkdir -p "$DEST"; cp -R "$TMP/skills/sustainable-engineering" "$DEST/" )
```

- **Five independent skills**: Alongside [sustainable-engineering](skills/sustainable-engineering/SKILL.md), copy any subset of [doc-stewardship](skills/doc-stewardship/SKILL.md), [unslop](skills/unslop/SKILL.md), [adversarial-review](skills/adversarial-review/SKILL.md), and [acceptance-gate](skills/acceptance-gate/SKILL.md) (zero cross-skill coupling).
- **Codex & Antigravity paths**: Codex uses `~/.agents/skills/` (global) or `<repo>/.agents/skills/` (project); Antigravity uses `~/.gemini/config/skills/` (global) or `<repo>/.agents/skills/` (project).

</details>

### 2. Five Orthogonal Skills

| Skill | Use when | What it does |
|---|---|---|
| [`sustainable-engineering`](skills/sustainable-engineering/SKILL.md) | Bootstrapping governance, shipping features, writing postmortems | `AGENTS.md` budgets, plain-outcome & anti-calque defaults, decision notes, ratchets, repo-wide comment deletion |
| [`doc-stewardship`](skills/doc-stewardship/SKILL.md) | Syncing docs after small PRs or pruning hot docs | `docs-context.mjs` minimal context routing, incremental sync, responsibility-based doc splitting |
| [`unslop`](skills/unslop/SKILL.md) | Explaining changes in plain words, fixing calques, or cleaning a PR | Plain human briefings, anti-calque localization, delete every comment but toolchain directives, route contracts/why, strip AI filler |
| [`adversarial-review`](skills/adversarial-review/SKILL.md) | Stress-testing a PR or design before merge | Plain-verdict read-only interrogation (only executed proofs survive) + beyond-`grep` blast-radius proof |
| [`acceptance-gate`](skills/acceptance-gate/SKILL.md) | Session start, handoff or rework | Read prior checks from Git, verify failure reasons, sign-offs and session IDs |

This repository commits its [acceptance rules](.github/acceptance.json) to Git. Read them at session start. Before delivery, run `node skills/acceptance-gate/scripts/verify-acceptance.mjs --project --base origin/master` in a clean checkout. Only `ready: true` indicates project acceptance. Retrospectives compare two inventories and keep transcripts local.

---

## 🔥 Why Vibe-Coded Repos Collapse

AI makes writing code fast, but without persistent decision memory and mechanical checks, repositories decay into unmaintainable one-off codebases:

| Collapse symptom | Why manual discipline fails | With Sustainable Engineering |
|---|---|---|
| `AGENTS.md` bloats to 5,000 words and gets ignored | More rules make every rule weaker | Hard **word budgets** keep standing orders dense (1–3 lines + link) |
| New sessions keep re-proposing already-rejected designs | Context resets every session | `.agents/notes/` mandates **`## Alternatives considered`**, searched before designing |
| 70 legacy `as any` or empty `catch` blocks stall new rules | Fixing all debt stops feature delivery | **Ratchet baseline** freezes legacy debt and fails only new violations |
| `docs/` fills with "previously", "(planned v2)", and stale tables | Readers stop trusting docs | **Facts vs. rationale split** + generated catalogs with freshness gates |
| Unit tests stay green while prod leaks orphaned processes | Mocks hide real boundaries | **Verify the world** through real entry paths + postmortem-to-guardrail loop |

> Scope honesty: automated scripts enforce what can be checked mechanically (budgets, note structure, links, ratchet monotonicity). Architecture boundaries and test assertion strength still depend on human review and project-specific gates.

---

## 🛠 Not Just Prompts: Zero-Dependency Checks

Ships with **10 standalone Node.js 24+ scripts** (6 in `sustainable-engineering` + 1 each in `doc-stewardship`, `unslop`, `adversarial-review`, and `acceptance-gate`, zero external dependencies) you can run directly or copy into `<repo>/scripts/governance/`:

```text
$ node scripts/governance/verify-doc-budgets.mjs --list
ok       450 / 600      75% AGENTS.md
ok      1284 / 1500     86% skills/sustainable-engineering/SKILL.md
OVER    2410 / 2000    121% docs/AGENTS.md   ← fails CI until relocated or condensed

$ node scripts/governance/ratchet-baseline.mjs --sarif eslint.sarif --base origin/main
ratchet-baseline failed: 1 new finding(s)
  [no-ts-any-cast] src/worker/shutdown.ts:42  const p = proc as any

$ node skills/unslop/scripts/verify-diff-hygiene.mjs
verify-diff-hygiene failed (1 blocking finding(s)):
  src/worker/shutdown.ts:42  [comment] Delete this comment; keep contracts in docs/...
```

| Script | Enforces | Anti-bypass design |
|---|---|---|
| [`verify-doc-budgets.mjs`](skills/sustainable-engineering/scripts/verify-doc-budgets.mjs) | Word ceilings on standing docs & live notes (glob defaults, CJK-aware) | `--base` blocks raised ceilings and looser overrides |
| [`verify-agent-notes.mjs`](skills/sustainable-engineering/scripts/verify-agent-notes.mjs) | Path layout, status, `Touches:`/`Supersedes:`, `--for-paths`/`--for-base`, `--warn-words` | Evicts superseded notes to `archived/`; `--base` freezes history |
| [`ratchet-baseline.mjs`](skills/sustainable-engineering/scripts/ratchet-baseline.mjs) | Freezes legacy debt; supports `match` fingerprints and native `--sarif` | `--base` blocks loosening, `--carry-existing` refactors, empty-scan guard |
| [`verify-md-links.mjs`](skills/sustainable-engineering/scripts/verify-md-links.mjs) | Relative Markdown links & GitHub/CJK anchors | Default-skips starter templates; hardened glob parsing |
| [`verify-governance-tree.mjs`](skills/sustainable-engineering/scripts/verify-governance-tree.mjs) | `AGENTS.md`/`CLAUDE.md` delegation, live ref checks (`--check-refs`), postmortems, `--append-only`, `--bilingual` | Blocks symlinks, stale paths/scripts/flags, dep notes, `--check-change-face` |
| [`sync-governance.mjs`](skills/sustainable-engineering/scripts/sync-governance.mjs) | Version/SHA-256 drift detection and upgrades for vendored scripts | `--check` reports drift; `--apply` upgrades cleanly |
| [`docs-context.mjs`](skills/doc-stewardship/scripts/docs-context.mjs) | Path routing, `#anchor` slices, `coupled` contracts, working-set word budgets | Verifies anchors, counts CJK words, enforces `maxContextWords` |
| [`verify-diff-hygiene.mjs`](skills/unslop/scripts/verify-diff-hygiene.mjs) | Deletes every comment but toolchain directives; blocks `@ts-ignore` and unexplained suppressions | Whole-repo scan, string/regex-aware lexer, `--snapshot`/`--verify-clean` |
| [`verify-review-proof.mjs`](skills/adversarial-review/scripts/verify-review-proof.mjs) | Verifies cited `file:line` and executes claims in isolated `TMPDIR` | Drops refuted claims; symlink-safe snapshot guard |
| [`verify-acceptance.mjs`](skills/acceptance-gate/scripts/verify-acceptance.mjs) | Replays acceptance and regression checks across sessions | `--record` saves checks, `--project --base` rejects omitted or rewritten rules |

All scripts support `--help` and `--version`, with uniform exit codes: `0` pass, `1` violation, `2` usage/config error.

---

## 🧭 The Four-Home Model

> **Tests guard the present. Notes guard the future. Postmortems turn every escape into both.**

| Home | Holds | Never holds | Deep dive |
|---|---|---|---|
| `AGENTS.md` (root & subtrees; `CLAUDE.md` imports `@AGENTS.md`) | Standing orders, 1–3 lines each + links | Stories, tutorials, restated details | [information-architecture.md](skills/sustainable-engineering/references/information-architecture.md) |
| `docs/` | Current facts: architecture, defensive habits, cookbooks, postmortems | Rationale, plans, "previously" | [defensive-habits.md](skills/sustainable-engineering/references/defensive-habits.md) · [evolution-and-incidents.md](skills/sustainable-engineering/references/evolution-and-incidents.md) |
| `.agents/notes/{lifecycle}/{class}/` | Why non-trivial decisions were made & what was rejected | Current-state reference, global `INDEX.md` | [agent-notes.md](skills/sustainable-engineering/references/agent-notes.md) |
| Automated checks (Hooks / Scripts / CI) | Every recurring review lesson checkable by machine | Checks nobody runs | [mechanical-enforcement.md](skills/sustainable-engineering/references/mechanical-enforcement.md) · [review-and-audit.md](skills/sustainable-engineering/references/review-and-audit.md) |

---

## 🪜 Progressive Adoption

Every rung delivers standalone value. Stop at the rung matching your repository size (**risk overrides rung**: an active incident or bleeding defect class can pull forward Workflow D or a targeted ratchet on Day 1):

| Rung | Effort | What you adopt |
|---|---|---|
| **Day 1** | 15 min | Root `AGENTS.md` + `CLAUDE.md` (`@AGENTS.md`); `.agents/notes/`; first note (merge new standing rules from [templates/AGENTS.md](skills/sustainable-engineering/templates/AGENTS.md) on upgrade) |
| **Week 1** | 1–2 hrs | Wire budgets, notes, links, tree, and diff-hygiene checks into CI; prove each fails once; one-page `<repo>/docs/architecture.md` |
| **Growing team** | Ongoing | Promote repeated review comments to checks; ratchet legacy debt; `CODEOWNERS`, hooks, postmortems, executed review proofs |
| **Scale** | Ongoing | Numbered guidelines, generated catalogs + `--check`, append-only checks, SARIF ratchets, `sync-governance.mjs` upgrades |

See [adoption-ladder.md](skills/sustainable-engineering/references/adoption-ladder.md) and the [13 copy-paste templates](skills/sustainable-engineering/templates/).

---

## 🧪 Dogfooded & Tri-Agent Verified

This repository maintains itself with its own rules ([AGENTS.md](AGENTS.md), [.agents/notes/](.agents/notes/README.md)), ships **parallel positive, negative-control, contract-parity, and isolation tests** verified on Node 24 in CI, and was stress-tested independently by **Claude Code**, **Codex**, and **Antigravity**.

## 🤝 Contributing

Read [AGENTS.md](AGENTS.md) before making changes, and run the full local checks before opening a PR:

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --warn-words 900
node skills/sustainable-engineering/scripts/verify-governance-tree.mjs --bilingual README.md:README.en.md
node skills/doc-stewardship/scripts/docs-context.mjs --manifest .github/docs-ownership.manifest.json --check
node skills/unslop/scripts/verify-diff-hygiene.mjs
```

## 🙏 Acknowledgements

- [**DeepSeek Harness**](https://github.com/deepseek-ai/deepseek-harness) — provenance of the `AGENTS.md` hierarchy, One Home Per Fact, Agent Notes lifecycle, word budgets, ratchet baselines, defensive habits, and testing principles, generalized here without stack lock-in.
- [**Lauren Tan (`@poteto`) / `pstack`**](https://github.com/cursor/plugins/tree/main/pstack) (MIT) — inspiration for default no-comments and suppression triage (`no-comments`), AI-tell removal and Diátaxis writing standards (`unslop` / `technical-writing`), and read-only adversarial interrogation and blast-radius proof (`interrogate` / `blast-radius`), adapted here to the four-home governance model.
- Linux.do community article [From the DSH source: how the DeepSeek Harness team maintains its project](https://linux.do/t/topic/2904342) — framing of facts-vs-causality separation and "tests guard the present, notes guard the future".

## 📄 License

[MIT](LICENSE)
