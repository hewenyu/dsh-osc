# Session and Rework Retrospective Loop

Run `verify-acceptance.mjs --retro <retro.json>` after multi-round PR rework, recurring CI failures, or periodic multi-agent reviews so lessons become executed checks instead of forgotten prose.

## 1. Collect 100% of sessions without sampling bias

List every session source for the repository (or workspace fleet) before classifying anything:

- Orchestrator session databases (read-only SQLite URI `?mode=ro` to avoid disturbing WAL locks) and multi-agent dispatch/message histories.
- CLI transcripts from every coding agent used (Claude Code, Codex, Antigravity/AGY including hidden `.system_generated/logs/` and pre-clear brains, Cursor, DeepSeek Harness `.jsonl`/`.zstd`).
- GitHub PR history, CI failure logs, and abandoned branches.

Link native session IDs to orchestrator records so linked sessions are unified instead of double-counted, while preserving standalone and subagent transcripts. Record exact `sessionsTotal` and `sessionsReviewed`. `--retro` fails exit `1` on undercount (`sessionsReviewed < sessionsTotal`, `incomplete_session_coverage`) and exit `2` on invalid overcount (`sessionsReviewed > sessionsTotal`).

## 2. Empirical acceptance-blocker taxonomy

Assign each deduplicated blocker one canonical `category`:

| Category | What blocks acceptance |
|---|---|
| `coupled_contract_config_drift` | Docs, bilingual READMEs, manifests, OpenAPI specs, schemas, enums, or cross-language payloads drift out of sync |
| `fix_induced_regression` | Patching one bug reopens another, causing 3–22 round rework loops |
| `fake_green_unrun_verification` | Passing unit tests/mocks survive deleting core guards; pipes mask failures; real entry paths stay unrun |
| `env_os_ci_asymmetry` | Local host passes while CI, 2-CPU containers, other OS symlinks, or different runtimes fail |
| `concurrency_lifecycle_and_security` | Races, deadlocks, stale async writes, timeout-equals-finished confusion, DoS amplification, secret leaks |
| `dirty_state_worktree_collision` | Concurrent agents share a worktree, leave probe artifacts, or collide on sequential migration numbers |
| `requirement_scope_drift` | Omitted user requirements, invented KPIs, or offline assumptions contradicted by real upstream data |
| `stale_context_memory_rot` | Outdated docs, obsolete API memory, or stale hand-maintained trackers steer agents wrong |
| `visual_ux_and_external_gate` | Layout overlap, asset artifacts, story/UX quality, or external account/notarization blocks (`403`) |
| `over_engineering_and_trust_noise` | Premature fragmentation/pendulums, invented metrics in handoffs, orchestrator silence false alarms, quota drops |

Keep objective, machine-checkable defects separate from subjective or external gates (`visual_ux_and_external_gate`). Do not pretend a shell exit code grades visual craft or narrative tension.

## 3. `retro.json` schema

```json
{
  "scope": "my-service (Q4 multi-agent sessions)",
  "sessionsTotal": 120,
  "sessionsReviewed": 120,
  "blockers": [
    {
      "id": "symlink-snapshot-bypass",
      "category": "env_os_ci_asymmetry",
      "severity": "P0",
      "occurrences": 2,
      "reworkRounds": 2,
      "rootCause": "Containment check compared resolved paths without canonicalizing parent symlinks",
      "evidence": [
        "tests/verify-diff-hygiene.test.mjs:111",
        "tests/verify-review-proof.test.mjs:104"
      ],
      "guardCommand": "node --test tests/verify-diff-hygiene.test.mjs tests/verify-review-proof.test.mjs",
      "guardNegativeCommand": "node -e \"process.exit(1)\""
    },
    {
      "id": "apple-notarization-403",
      "category": "visual_ux_and_external_gate",
      "severity": "P1",
      "occurrences": 2,
      "reworkRounds": 1,
      "rootCause": "Expired developer agreement returned HTTP 403 after build and signing passed",
      "evidence": ["session:liveChat-pr-23"],
      "waivedBy": "release-owner",
      "trackingRef": "ISSUE-403"
    }
  ]
}
```

## 4. Promotion rule

A blocker **must** carry an executed `guardCommand` (exiting `0` in isolated external `TMPDIR` with `pipefail`) — or both `waivedBy` and `trackingRef` for external/unautomatable risks — whenever **any** of these holds:

- `severity === "P0"`
- `occurrences >= 2`
- `reworkRounds >= 3`

Whenever `guardNegativeCommand` is supplied, it **must exit non-zero** to prove the regression check actually fails when broken. Missing guardrails, failing `guardCommand`, tautological `guardNegativeCommand`, partial coverage (`sessionsReviewed < sessionsTotal`), or worktree mutations fail with exit `1`; impossible overcounts (`sessionsReviewed > sessionsTotal`) fail schema validation with exit `2`.

## 5. Multi-language guardrail examples

- **Go:** `go test -race -run TestIdempotency ./...`
- **Python:** `pytest tests/test_contracts.py -q`
- **TypeScript / Node:** `node --test tests/contracts.test.mjs`
- **Rust:** `cargo test --test integration_shutdown --locked`
