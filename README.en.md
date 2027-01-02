# Sustainable Engineering

[简体中文](README.md) · [CI](https://github.com/hewenyu/dsh-osc/actions/workflows/verify.yml) · [MIT](LICENSE)

One [Agent Skill](skills/sustainable-engineering/SKILL.md) for long-lived projects. A new session can discover why a design exists, which behaviors must survive and how to reproduce a past failure without the original conversation.

## Install

```sh
npx skills add hewenyu/dsh-osc
```

Add `-g` for a global installation. In the Claude Code marketplace:

```text
/plugin marketplace add hewenyu/dsh-osc
/plugin install sustainable-engineering@dsh-osc
```

Fresh manual install for Codex. Use `.agents/skills` for a project or `~/.gemini/config/skills` for Antigravity user installs.

```sh
DEST=~/.agents/skills
( set -e; TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git clone --depth 1 https://github.com/hewenyu/dsh-osc.git "$TMP"
  mkdir -p "$DEST"; test ! -e "$DEST/sustainable-engineering"
  cp -R "$TMP/skills/sustainable-engineering" "$DEST/" )
```

Version 2.0 ships one entry. Review local changes before removing separate plugins or copies and installing the complete directory. Project scripts, standing instructions and CI do not update automatically.

## Start with one change

Suppose a Go response field becomes optional. Find how the TS client distinguishes a missing field from an empty one. Feed both responses into the actual client. Keep a counterexample and verify the failure reason. A new session can rerun it instead of trusting a summary.

| Task | Ask the agent to |
|---|---|
| Take over a project | Read standing rules, acceptance checks and decisions touching the paths. Report conflicts rather than guessing. |
| Ship a feature or fix | Reproduce the problem and fix the cause with tests and updated contracts. Commit mechanical moves separately. |
| Optimize a hot path | Estimate a hardware bound and measure the real entry path at scale. Compare designs and retain only measured gains with correct results. |
| Maintain docs and clean code | Edit affected paragraphs only. Encode real constraints in tests. Explanations never authorize edits. |
| Review without edits | Verify critical assumptions independently. Separate setup failures from product failures. |
| Accept and learn | Replay existing cases in a clean checkout, check manual approvals and turn repeated rework into project checks. |

Choose [templates](skills/sustainable-engineering/templates/) using the [adoption ladder](skills/sustainable-engineering/references/adoption-ladder.md). Put standing rules in `AGENTS.md`, current contracts in docs, and trade-offs and rejected alternatives in decision records.

## Tools

Ten independently copyable scripts use only Node.js 24+ built-ins. All support `--root`, `--help`, `--version`. Exit codes: 0 success, 1 violation, 2 usage or configuration error.

| Script | Purpose |
|---|---|
| [docs-context.mjs](skills/sustainable-engineering/scripts/docs-context.mjs) | Find required sections, coupled files and unmapped paths |
| [verify-agent-notes.mjs](skills/sustainable-engineering/scripts/verify-agent-notes.mjs) | Query and validate decisions and detect superseded records |
| [verify-doc-budgets.mjs](skills/sustainable-engineering/scripts/verify-doc-budgets.mjs) | Check multilingual word budgets and policy changes |
| [verify-md-links.mjs](skills/sustainable-engineering/scripts/verify-md-links.mjs) | Resolve relative links and heading anchors |
| [verify-governance-tree.mjs](skills/sustainable-engineering/scripts/verify-governance-tree.mjs) | Check standing instructions, command references, bilingual docs and release constraints |
| [verify-diff-hygiene.mjs](skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs) | Report comments to remove and invalid suppressions |
| [ratchet-baseline.mjs](skills/sustainable-engineering/scripts/ratchet-baseline.mjs) | Freeze legacy debt and block new findings |
| [verify-review-proof.mjs](skills/sustainable-engineering/scripts/verify-review-proof.mjs) | Execute review evidence and verify citations, diagnostics and snapshots |
| [verify-acceptance.mjs](skills/sustainable-engineering/scripts/verify-acceptance.mjs) | Replay acceptance criteria, regressions and retrospective checks |
| [sync-governance.mjs](skills/sustainable-engineering/scripts/sync-governance.mjs) | Compare or upgrade project copies of the scripts |

## How this project checks itself

This repository follows [AGENTS.md](AGENTS.md) and its [acceptance ledger](.github/acceptance.json). Tests install the skill in a temporary directory, exercise all ten tools, verify bilingual entry points and documentation routing, and introduce known failures to prove the checks work.

```sh
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-acceptance.mjs --project --base origin/master --timeout-ms 60000
node benchmarks/context.mjs
```

Use full history and the actual target branch in a clean checkout. Only `ready: true` confirms recorded acceptance. Review inputs before running commands with your permissions. Pass two versions of `docs-context.mjs` to the benchmark to compare them with output equality checked on each run.

## Provenance

Repository memory and governance draw on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Cleanup and independent review draw on [pstack](https://github.com/cursor/plugins/tree/main/pstack). Neither is a runtime dependency.
