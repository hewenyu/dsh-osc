---
name: acceptance-gate
description: >-
  Use before claiming a task or PR is done ("验收", "self-check before sign-off",
  "definition of done") or when running a retrospective over AI agent sessions and
  multi-round PR rework ("复盘", "why did acceptance block", "turn rework into gates").
  Enforces 1:1 requirement-to-command proof, negative controls, coupled-file parity,
  prior-round regression freeze, honest manual/visual sign-off gates, and 100%-coverage
  session retrospectives via verify-acceptance.mjs. Independently installable skill.
---

# Acceptance Gate: Pre-Delivery Proof and Session Retrospective

Most acceptance failures happen **after** unit tests and linters turn green: coupled files drift, fixes break earlier rounds, mocks hide real failures, OS symlinks diverge from Linux CI, or visual checks get disguised as passing commands. This skill closes that gap from two directions: a strict self-acceptance gate before claiming "done", and a full-coverage retrospective loop that turns recurring rework into permanent checks.

## Hard rules

1. **Map every requirement 1:1 to evidence.** Never summarize "looks good" or drop an awkward requirement silently.
2. **Prove guards fail.** A passing command proves nothing without a failing negative control (`negativeCommand`) when adding tests, checks, or boundary guards.
3. **Never let pipes mask exit codes.** Run verification with `pipefail` (`verify-acceptance.mjs` probes a `pipefail`-capable POSIX shell such as `bash -e -o pipefail -c`).
4. **Separate objective checks from manual sign-off.** Visual quality, UX feel, real-device behavior, story pacing, and external account gates belong in `manual_gate` — never fake them with exit code `0`.
5. **Audit 100% of sessions in retrospectives.** Sampling skips hide the worst rework chains; `verify-acceptance.mjs --retro` exits `1` on undercount (`sessionsReviewed < sessionsTotal`) and `2` on overcount (`sessionsReviewed > sessionsTotal`).
6. **Keep repositories untouched during verification.** Run probes with isolated external `TMPDIR` and verify worktree snapshot parity before and after.

## Mode 1: pre-delivery acceptance gate

Run before opening a PR, merging, or reporting completion ([schema and multi-language traps](references/acceptance-matrix-and-proof.md)):

1. **List every explicit user requirement and contract** in an external `acceptance.json` (`--spec`).
2. **Bind each objective item to a real-entry command** (Go CLI `go test -race`, Python `pytest -q`, TypeScript `node --test`, Rust `cargo test --locked`), plus `expectOutput` / `notOutput` and a `negativeCommand` that must exit non-zero.
3. **Declare coupled paths** (bilingual docs, manifests, schemas, OpenAPI specs, migrations) and pass `--base <git-ref>`. If a changed file triggers `when` without updating `require`, acceptance fails.
4. **Freeze prior rework counterexamples** inside `regressionSuite` so Round N fixes cannot re-break Rounds 1..N-1.
5. **Label non-mechanical items honestly** as `kind: "manual_gate"` with `inspector` and `pendingReason` (or `signedOffBy` + `evidence`). Pass `--require-signoff` to block release until signed.
6. **Execute:**

```sh
node scripts/verify-acceptance.mjs --spec /tmp/acceptance.json --base origin/main --require-negative-controls
```

## Mode 2: session and rework retrospective

Use after multi-round PR rework, recurring CI failures, or periodic engineering reviews ([taxonomy and workflow](references/session-retrospective-loop.md)):

1. **Inventory every session across local stores** (Orca journals, orchestration logs, Claude/Codex/AGY/Cursor/DSH transcripts) with zero sampling skips.
2. **Classify each blocker** into one of the ten empirical categories in `session-retrospective-loop.md`, recording severity (`P0`/`P1`/`P2`), `occurrences`, `reworkRounds`, root cause, and exact evidence citations (`sessionId`, PR, or `file:line`).
3. **Convert high-impact blockers into executed checks.** Every `P0`, `occurrences >= 2`, or `reworkRounds >= 3` item must bind either a passing `guardCommand` (with optional failing `guardNegativeCommand`) or an explicit `waivedBy` + `trackingRef`.
4. **Execute:**

```sh
node scripts/verify-acceptance.mjs --retro /tmp/retro.json --json
```

## Tool

[`scripts/verify-acceptance.mjs`](scripts/verify-acceptance.mjs) is a standalone zero-dependency Node.js (>= 24) script (`--help`, `--version`, exits `0` ok, `1` failure/drift, `2` usage/schema error):

- `--snapshot <out-file>` / `--verify-clean <snapshot-file>`: external symlink-safe worktree cleanliness guard.
- `--spec <acceptance.json>`: runs criteria, `pipefail` checks, negative controls, `--base` coupled globs, `regressionSuite`, and `manual_gate` reporting (`--require-negative-controls`, `--require-signoff`, `--require-clean`, `--check-snapshot`, `--out`, `--timeout-ms`).
- `--retro <retro.json>`: enforces `sessionsReviewed === sessionsTotal`, canonical categories, and executed permanent guardrails on recurring or `P0` blockers.

## Output contract

Lead with a plain 1–3 sentence verdict: ready vs. blocked, which requirements passed or remain pending manual sign-off, and next action. Follow with exact commands run, `acceptance.json` / `retro.json` results, and unrun/pending gates.

## References

| Load | When |
|---|---|
| [acceptance-matrix-and-proof.md](references/acceptance-matrix-and-proof.md) | Authoring `acceptance.json`, avoiding fake greens, and freezing multi-round regressions |
| [session-retrospective-loop.md](references/session-retrospective-loop.md) | Scanning all AI agent sessions, classifying blockers, and authoring `retro.json` |
