# Interrogate protocol: fresh-context and multi-model breaking

Use an independent read-only perspective to verify boundary behavior, not style preferences.

## Why fresh context and model diversity matter

The session that wrote a change shares the exact assumptions that caused its bugs. A fresh read-only subagent — or better, two or three adversaries across distinct model families or separate worker sessions — approaches the diff without sunk-cost bias and probes different failure classes (state races, path canonicalization, error handling, boundary bypasses).

## Preparing isolated scope

- **Committed branch diff:** pass the merge-base comparison (`git diff <base>...HEAD`, or resolve `base_sha=$(git merge-base <base> HEAD)` and inspect `"$base_sha..HEAD"`).
- **Uncommitted working-tree changes:** if spawning parallel workers in separate worktrees, copy staged, unstaged, and untracked diff artifacts into each throwaway worktree so adversaries test the exact code under review; otherwise run read-only adversaries that keep temporary probe scripts in `mktemp -d` outside the repository.
- **Designs and plans (before code exists):** adversaries probe the *current* codebase with small scripts or throwaway prototypes to falsify assumptions in the proposal (for example, proving an API does not preserve ordering under concurrency).

## Structured claims brief (`claims.json`)

Set `TOOLS` to the reviewed tools directory. Capture a pre-review snapshot outside the repository, then give each reviewer the scope, intent, relevant instructions and this brief:

```sh
REVIEW=$(mktemp -d)
node "$TOOLS/verify-review-proof.mjs" --snapshot "$REVIEW/pre.json"
```

> Break this change against its stated intent and repository contracts. Do not edit tracked repository files; put any probe scripts in a temporary directory and clean them up. Emit candidate findings as JSON matching `claims.json` (`intent`, optional `safetyFact`, `findings[]`):
> - `reproduced` / `verified`: require `title`, `grade`, `file` (repo-relative), `line` (1-based), runnable `command` and `expectOutput` (specific substring or `/regex/flags` that cannot match empty output). For `reproduced`, require the exact `expectExit` from 1 to 125. Verified claims and executed safety facts default to 0 and also need an output assertion.
> - `static lead`: omit `command` and state `blockedBy` (only when a required external service, OS, or credential is absent).
>
> Omit style preferences, naming critiques, and unexecuted guesses. Zero findings is a valid result.

## Verification and triage by code

Never forward raw subagent claims unverified. Execute the merged `claims.json` via [`../scripts/verify-review-proof.mjs`](../scripts/verify-review-proof.mjs):

```sh
node "$TOOLS/verify-review-proof.mjs" --verify "$REVIEW/claims.json" --check-snapshot "$REVIEW/pre.json" --drop-refuted --json
```

1. Inspect each command before executing it in a trusted checkout. A private temporary directory does not restrict permissions. POSIX uses Bash with `pipefail`; on Windows check each pipeline stage explicitly. Any invalid `file:line`, failed `safetyFact`, or dirtied worktree exits `1`.
2. Missing required assertions invalidate the input (exit `2`). With `--drop-refuted`, wrong status, timeout or output mismatch puts the finding in `dropped[]`. Keep only `verified[]` and list environment-blocked items under `staticLeads[]`.
3. Deduplicate `verified[]` entries sharing one root cause, crediting the strongest reproduction command.

## Provenance

Adapted from [Lauren Tan (`@poteto`) / pstack](https://github.com/cursor/plugins/tree/main/pstack) (`interrogate`, MIT), integrated with evidence grading and repository decision-memory checks.
