# Session and rework retrospective

## Establish the denominator first

Decide which repositories, time window and stores are in scope. Export a separate local inventory before classification. Include orchestrator journals, read-only SQLite dispatch records, CLI and editor transcripts, subagents and independently started sessions. Preserve source health. If a store is missing or unreadable, mark it incomplete. Link records across stores only when their native identifiers establish the relationship. Keep unrelated sessions distinct.

Use stable, pseudonymous IDs. Retain raw transcripts and the lookup table locally. The verifier reads the inventory and review JSON only. It cannot discover an omitted store or judge the depth of a human review.

```json
{
  "scope": "service-q4",
  "sources": [
    {
      "id": "journal",
      "status": "complete",
      "sessions": [
        {"id": "dispatch-a", "canonicalId": "s1"},
        {"id": "dispatch-b", "canonicalId": "s2"}
      ]
    },
    {
      "id": "cli",
      "status": "complete",
      "sessions": [{"id": "local-a", "canonicalId": "s1"}]
    }
  ]
}
```

## Review every unique session

Record evidence even when no issue was found. Reconcile counts with the unique canonical IDs. Every native ID must be unique within its source. Every canonical ID must appear exactly once in `reviewed`. Counts alone, duplicate or unknown reviews, incomplete sources, unmatched scopes and references to unreviewed sessions cannot pass.

```json
{
  "scope": "service-q4",
  "sessionsTotal": 2,
  "sessionsReviewed": 2,
  "reviewed": [
    {"id": "s1", "evidence": "local-review:17"},
    {"id": "s2", "evidence": "local-review:22"}
  ],
  "blockers": [
    {
      "id": "bad-import",
      "category": "fix_induced_regression",
      "severity": "P0",
      "occurrences": 2,
      "reworkRounds": 3,
      "rootCause": "Missing order IDs reached the importer",
      "evidence": ["session:s1", "session:s2"],
      "guardCommand": "node cli.mjs validate tests/order.json",
      "guardExpectOutput": "order is valid",
      "guardNegativeCommand": "node cli.mjs validate tests/missing-id.json",
      "guardNegativeExpectExit": 2,
      "guardNegativeExpectOutput": "order.id is required"
    }
  ]
}
```

## Keep the lesson across sessions

```sh
node "$GATE" --retro "$REVIEW" --inventory "$INVENTORY" --record
node "$GATE" --retro "$REVIEW" --inventory "$INVENTORY" --json
```

Registration writes blocker records, including their evidence references, to `.github/acceptance.json`. Sanitize these fields before committing. The raw inventory and per-session review stay outside Git. Reuse the same blocker ID, category and root cause. Distinct observations add occurrences. Replaying the same evidence does not increment the count. Keep references stable and do not split one occurrence into multiple evidence submissions.

Register an open blocker even before a test exists. Omit all guard fields until the command pair is ready. A P0, two occurrences or three rework rounds block delivery until a guard passes or a named owner records a waiver with `waivedBy` and `trackingRef`. Use waivers only for external or unautomatable decisions. A real guard can replace a waiver. Review both commands before execution. The failing case must produce the specific diagnostic and exit code. Do not turn a setup failure into evidence.

Review and commit the ledger. Every future project check replays the saved commands without loading past transcripts. A later retrospective verifies its own inventory and rechecks the project's existing guards. Keep the project gate in CI, with full Git history and the actual target ref.

## Classify each blocker once

| Category | Typical evidence |
|---|---|
| `coupled_contract_config_drift` | Schema, public docs or generated code disagree |
| `fix_induced_regression` | A later fix breaks an earlier case |
| `fake_green_unrun_verification` | A check never runs or fails for the wrong reason |
| `env_os_ci_asymmetry` | Different OS, runtime or container behavior |
| `concurrency_lifecycle_and_security` | Races or lifecycle errors |
| `dirty_state_worktree_collision` | Shared worktree changes or duplicate migrations |
| `requirement_scope_drift` | Omitted acceptance criteria or invented scope |
| `stale_context_memory_rot` | Outdated docs or decisions |
| `visual_ux_and_external_gate` | Real device, visual or external account review |
| `over_engineering_and_trust_noise` | Unnecessary complexity or unsupported claims |
