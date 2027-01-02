# Agent Note: Ship doc-stewardship as an independent companion skill alongside sustainable-engineering

Status: implemented
Archived: 2027-01-01
Touches: skills/sustainable-engineering/SKILL.md, skills/doc-stewardship/**, .claude-plugin/marketplace.json, .github/doc-budgets.manifest.json

## Problem

Teams running multi-agent pipelines with mixed model sizes assign dedicated low-cost models (`doc-steward`) to post-PR doc synchronization, context slicing, and periodic pruning. Putting that workflow and its routing tooling inside `skills/sustainable-engineering/SKILL.md` forces small-model stewards to load a 1,400-word governance manual covering incidents, ratchets, and bootstrapping, while widening the core skill's trigger surface for solo repositories that never run a steward loop.

## Decision

Organize `dsh-osc` as two independently installable skills under `skills/`:

- `skills/sustainable-engineering/` (900–1,500 words, 7 references, 6 scripts): universal repository governance (`AGENTS.md`, decision notes, glob budgets, ratchets, defensive habits, vertical slicing, postmortems).
- `skills/doc-stewardship/` (500–800 words, 2 references, 1 script `docs-context.mjs`, 1 template): incremental post-PR doc sync, periodic pruning, and declared path-to-doc context routing.
- Subsequently extended to four independent skills (`unslop`, `adversarial-review`) in [2026-12-02-unslop-and-adversarial-review-skills.md](2026-12-02-unslop-and-adversarial-review-skills.md).

Independence constraints:

- `skills/doc-stewardship/` has no relative links into `../sustainable-engineering/`, no shared runtime imports, and no symlinks; it defers to the downstream repository's own `AGENTS.md` and note policies.
- `.claude-plugin/marketplace.json` keeps the existing `sustainable-engineering` plugin unchanged and adds a separate `doc-stewardship` plugin entry so downstream repositories opt in explicitly.
- Repository standing budgets (`AGENTS.md` and `.github/doc-budgets.manifest.json`) enforce separate entry ceilings per skill (core 900–1,500; companion 500–800).

## Alternatives considered

- **Keep one skill and add a `multi-agent-and-stewardship.md` reference.** Rejected: small-model steward runs still pay the full core `SKILL.md` entry budget, and core triggers become overloaded.
- **Split into three or more skills (`sustainable-engineering`, `doc-stewardship`, `change-slicing`, `context-routing`).** Rejected: vertical slicing belongs to Workflow B and context routing is the mechanism of stewardship; extra skills cause overlapping triggers and fragmented installation.
- **Export both skills inside the existing `sustainable-engineering` plugin.** Rejected: silently adds new skill triggers to existing downstream installs without opt-in.

## Consequences

- Solo repositories install only `sustainable-engineering` with no added ceremony.
- Multi-agent repositories install both skills and load only the ~650-word `doc-stewardship` entry for small-model steward workers.
- Both skills remain independently copyable and testable without cross-directory coupling (extended to `unslop` and `adversarial-review` in [2026-12-02-unslop-and-adversarial-review-skills.md](2026-12-02-unslop-and-adversarial-review-skills.md)).
