# AGENTS.md

This repository ships one [Sustainable Engineering skill](skills/sustainable-engineering/SKILL.md). Read it before changing the skill. Apply its rules here. Start each session with the [project ledger](.github/acceptance.json). Inspect commands before running them.

## Commands

Use Node.js 24+ from the repository root. Replace `origin/master` with the actual target branch when needed. Run the final command only in a clean checkout with the ledger committed.

```sh
node skills/sustainable-engineering/scripts/docs-context.mjs --manifest .github/docs-ownership.manifest.json --base origin/master
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --for-base origin/master
node --test tests/*.test.mjs
node skills/sustainable-engineering/scripts/verify-doc-budgets.mjs --manifest .github/doc-budgets.manifest.json --base origin/master
node skills/sustainable-engineering/scripts/verify-md-links.mjs
node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --warn-words 900 --base origin/master
node skills/sustainable-engineering/scripts/verify-governance-tree.mjs --bilingual README.md:README.en.md --base origin/master
node skills/sustainable-engineering/scripts/docs-context.mjs --manifest .github/docs-ownership.manifest.json --check
node skills/sustainable-engineering/scripts/verify-diff-hygiene.mjs
node skills/sustainable-engineering/scripts/verify-acceptance.mjs --project --base origin/master --timeout-ms 60000
```

## Rules

- Publish one entry of 900 to 1,500 words, one plugin and one version. Keep the skill independently copyable. Route depth to [references](skills/sustainable-engineering/references/) and update the [ownership map](.github/docs-ownership.manifest.json) with contract changes.
- Scripts are independent `.mjs` files using `node:` built-ins only. Keep `globSource` identical across consumers. Provide `--help`, `--version`, exits 0/1/2, and a dedicated passing and negative test in a temporary directory removed on teardown.
- Report conflicts between observed behavior and intended contracts. Test the real entry path. Fix causes, not symptoms. Keep [measured gains](skills/sustainable-engineering/references/performance.md) on hot paths and simple fixes on cold ones.
- Record substantial decisions and alternatives in [notes](.agents/notes/README.md). Register regressions and recurring blockers before handoff; review and commit the ledger with tests. Only `ready: true` confirms project acceptance.
- Keep [Chinese](README.md) and [English](README.en.md) headings, links, installation paths and claims aligned. Write stack-neutral guidance, keep identifiers literal and lead replies with outcomes. Remove source comments except toolchain directives. Link facts instead of copying them.
- `CLAUDE.md` imports `@AGENTS.md`. Edit this file, not the import.
