# Agent Note: Separate mutating unslop and read-only adversarial-review companion skills

Status: implemented
Archived: 2027-01-01
Touches: skills/unslop/**, skills/adversarial-review/**, .claude-plugin/marketplace.json, .github/doc-budgets.manifest.json

## Problem

AI agents routinely pollute diffs with redundant comments that drift from code, warning comments that no gate enforces, and inflated prose ("delve", "serves as", vague metaphors), while author-session self-reviews miss non-obvious boundary breakage. Adapting the complementary execution disciplines from `pstack` (`no-comments`, `unslop`, `interrogate`, `blast-radius`) raises two design hazards: (1) deleting comments by dumping line-by-line code explanations into `docs/` turns `docs/` into a faster-rotting copy of code, and (2) bundling comment/prose editing with adversarial PR breaking in a single skill confuses mutating cleanup runs with strictly read-only review runs.

## Decision

1. **Comment deletion in core governance and `unslop`:** every source comment is deleted unless the toolchain itself parses it; what a comment carried is routed four ways — reshape confusing own code and delete the comment; encode operational warnings into types, runtime invariants, tests, or ratchets; consolidate module/public contracts into `docs/`; and move rationale/rejected options into `.agents/notes/`. The allowlist and the whole-repository scan are defined in [2026-12-31-repo-wide-comment-deletion.md](../../implemented/architecture/2026-12-31-repo-wide-comment-deletion.md), which replaced the earlier five-category allowlist.
2. **Add two orthogonal, independently installable companion skills (500–800 word `SKILL.md` entries, exported as separate marketplace plugins):**
   - `skills/unslop/` (mutating pre-PR cleanup): four-way comment routing, correctness-suppression triage, AI-tell elimination, and Diátaxis single-mode prose tightening.
   - `skills/adversarial-review/` (strictly read-only breaker): fresh-context interrogation where only executed failures survive, plus beyond-`grep` blast-radius analysis proving the core safety invariant on a 5-step execution ladder.

## Alternatives considered

- **Combine `unslop` and `adversarial-review` into one `pre-merge-review` skill.** Rejected: `unslop` edits source and docs, whereas `adversarial-review` must stay strictly read-only so parallel adversaries never mutate tracked files during review.
- **Move all deleted comments into `docs/` and treat `docs/` as unconditional truth over code.** Rejected: function-level narration rots even faster in `docs/`, and stale docs would cause future agents to revert valid code fixes; `docs/` owns published contracts, while disagreement with code/tests surfaces an observed-vs-intended discrepancy to report explicitly.
- **Ship a regex AI-slop word-blacklist script.** Rejected: context-blind word bans (`surface`, `landscape`, `plan`) cause false positives on legitimate domain terms, repeating the failure mode already rejected in [2026-11-28-advisory-docs-context-routing.md](../../implemented/process/2026-11-28-advisory-docs-context-routing.md).
- **Port `poteto-mode` and its 22 orchestration playbooks.** Rejected: couples repository governance to a specific session orchestrator and Cursor-specific features.

## Consequences

- Downstream teams can install `sustainable-engineering` alone or add any subset of `doc-stewardship`, `unslop`, and `adversarial-review` with zero cross-skill link or runtime coupling.
- `tests/contracts.test.mjs` verifies standalone isolation, frontmatter, and link resolution for all four skills independently.
- Follow-up: [2026-12-21-plain-language-in-existing-skills.md](2026-12-21-plain-language-in-existing-skills.md) adds an upfront read-only deliverable gate to `unslop` so reply-only plain-language explanations and pasted-text rewrites never trigger mutating diff or comment passes.
