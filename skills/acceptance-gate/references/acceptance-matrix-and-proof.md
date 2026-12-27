# Acceptance Matrix and Anti-Fake-Green Proof

Use `verify-acceptance.mjs --spec <acceptance.json>` to turn every user requirement into an executed verification matrix before claiming a task or PR is complete.

## `acceptance.json` schema

```json
{
  "criteria": [
    {
      "id": "cli-exit-code",
      "requirement": "CLI rejects invalid config with exit 2 and emits stderr reason",
      "kind": "executed",
      "command": "node dist/cli.mjs --config bad.json",
      "expectExit": 2,
      "expectOutput": "/invalid config/i",
      "notOutput": "TypeError",
      "negativeCommand": "node dist/cli.mjs --config good.json && exit 1 || exit 0",
      "requireNegative": true,
      "coupled": ["docs/cli.md", "tests/cli.test.mjs"]
    },
    {
      "id": "mobile-375px-layout",
      "requirement": "Checkout modal fits 375px viewport without overlapping close button",
      "kind": "manual_gate",
      "inspector": "product-owner",
      "pendingReason": "Needs real Playwright/device screenshot review"
    }
  ],
  "coupled": [
    {
      "when": ["api/openapi/**/*.yaml"],
      "require": ["src/generated/**", "docs/api.md"],
      "reason": "Keep generated types and contract docs aligned with OpenAPI edits"
    }
  ],
  "regressionSuite": [
    {
      "id": "round-2-lock-order",
      "round": 2,
      "description": "Concurrent cancel during freeze must not deadlock",
      "command": "go test -race -run TestCancelDuringFreeze ./internal/order/...",
      "expectExit": 0
    }
  ]
}
```

### Field rules

- `criteria` (required, non-empty): unique `id`, non-empty `requirement`, `kind` defaults to `"executed"`.
- Executed criteria run synchronously in `cwd: --root` with isolated external `TMPDIR`/`TMP`/`TEMP` and a probed `pipefail`-capable POSIX shell (preferring `bash -e -o pipefail -c`; `cmd.exe /d /s /c` on Windows). Commands must await any child processes they spawn.
  - `expectExit`: non-negative integer (default `0`).
  - `expectOutput` / `notOutput`: literal substring or `/regex/flags`.
  - `negativeCommand`: **must exit non-zero**; exiting `0` fails the criterion with `tautological_guard`.
  - `coupled`: repo-relative globs that must match at least one changed file when `--base <git-ref>` is supplied.
- `manual_gate` criteria require `inspector` plus either (`signedOffBy` and `evidence`) or `pendingReason`. Unsigned gates print prominently as pending and fail exit `1` when `--require-signoff` is passed.
- `coupled` top-level rules evaluate only when `--base <git-ref>` is provided; omitting `--base` emits an advisory warning.
- `regressionSuite` runs every frozen counterexample from earlier audit rounds so Round N fixes cannot re-break Rounds 1..N-1.
- Worktree safety: `--spec` captures SHA-256 hashes (and symlink targets) plus `git status --porcelain=v1 -z` before and after running commands, failing exit `1` if any command modifies, creates, or deletes repository files. `--snapshot`, `--verify-clean`, `--check-snapshot`, and `--out` reject paths inside `--root` using `lstatSync`/`readlinkSync` canonicalization (blocking macOS `/tmp -> /private/tmp`, symlink-alias, and dangling-symlink escapes).

## Six traps this matrix blocks

1. **Silent requirement omission.** Every user ask needs its own `criteria[].id`; leaving an awkward requirement unmapped is immediately visible.
2. **Fake-green and pipe-masked passes.** A test suite stays green even when the guard is deleted, or `check | tail` hides a non-zero exit code. Require `pipefail`, output assertions, and failing `negativeCommand` probes (`--require-negative-controls`).
3. **Coupled-file drift.** Code changes while bilingual READMEs, plugin manifests, OpenAPI specs, or migration indexes stay stale. Enforce `coupled` globs against `--base <git-ref>`.
4. **Whack-a-mole regressions (fix A, break B).** Multi-round PR fixes often patch one race while reopening an earlier round's failure. Keep prior counterexamples active inside `regressionSuite`.
5. **OS, symlink, and container asymmetry.** Local macOS passes while Linux 2-CPU containers fail on PID-1 reaping, CGO races, connection pools, or non-symlinked temp paths. Include cross-platform probes where affected (for example `python3 -m pytest`, `cargo test --locked`, or `docker run --cpus=2`).
6. **Disguised manual gates.** Successful build exit codes never prove visual alignment, image cutout cleanliness, story pacing, or external store notarization (`403`). Track them as `manual_gate` rather than pretending a script passed them.

## Stack-agnostic command examples

- **Go:** `go test -race ./... && go vet ./...`
- **Python:** `pytest -q -k "test_idempotency"`
- **TypeScript / Node:** `node --test tests/*.test.mjs`
- **Rust:** `cargo test --locked --all-targets`
- **Cross-check symlink boundary:** create a temporary symlink alias to the repository and confirm the CLI rejects writing `--out` or `--snapshot` through that alias with exit `2`.
