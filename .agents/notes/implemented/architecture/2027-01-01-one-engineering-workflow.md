# Agent Note: Install one workflow and load task-specific evidence

Status: implemented
Touches: skills/sustainable-engineering/**, tests/**, benchmarks/**, .github/**, .claude-plugin/**, AGENTS.md, README*.md
Supersedes: 2026-11-28-independent-core-and-doc-stewardship-skills.md, 2026-12-02-unslop-and-adversarial-review-skills.md, 2026-12-21-plain-language-in-existing-skills.md

## Problem

Independent installs can drift across machines. A project can request a decision lookup or a review protocol that the installed version does not understand. Routing a script, its tests and its entry together exceeded the working-set budget in all ten cases. A missing program could even qualify as a reproduced failure during review while acceptance rejected it.

## Decision

Ship one installable skill with one release version. Separate permissions by task and load references by intent. Keep each tool copyable. Prove publication, isolated installation, routing, evidence and historical acceptance on the shipped files. Require a diagnostic and a precise failure status in reviews. Use the same checks for this repository and downstream projects.

## Alternatives considered

- **Independent releases.** The [split](../../archived/architecture/2026-11-28-independent-core-and-doc-stewardship-skills.md) reduced entry size but forced users to reconcile versions. Preserve the [review boundary](../../archived/architecture/2026-12-02-unslop-and-adversarial-review-skills.md) and [reply-only scope](../../archived/architecture/2026-12-21-plain-language-in-existing-skills.md) without independent installs.
- **Concatenate manuals or raise budgets.** Both make routine sessions pay for unrelated tasks. Bind the common contract once and let task sections point to detail.
- **Reset historical checks.** This loses the failures that motivated them. Compare historical commands against Git-confirmed same-name tool moves. Retiring an entire tool directory projects a simple extension trigger onto all its moved files. Changes to assertions, missing cases or incomplete moves still fail.

## Consequences

No alternate install paths or forwarding scripts. Changes to entry and tests can be checked in one context. Retain the word ceiling of moved documents, and retire exact entries with a deleted directory. Historic globs remain protected. A measured optimization must keep results equivalent: [the scale benchmark](../../../../benchmarks/context.mjs) compares complete routing output at three sizes. Section costs use disjoint prefix totals; each heading enters and leaves its parent stack once.
