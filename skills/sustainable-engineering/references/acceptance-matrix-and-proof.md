# Acceptance matrix and project rules

## Register before handoff

Run commands from the target Git root. Set `GATE` to the reviewed verifier, `BASE` to the actual target ref, and `TASK` to a task JSON file. In an adopted project, read `.github/acceptance.json` before editing. Use the same IDs across sessions. Record an issue as soon as it becomes reproducible.

```json
{
  "criteria": [
    {
      "id": "config-format",
      "requirement": "Accept supported configs and explain invalid ones",
      "command": "node cli.mjs --config tests/valid.json",
      "expectOutput": "configuration loaded",
      "notOutput": "TypeError",
      "negativeCommand": "node cli.mjs --config tests/invalid.json",
      "negativeExpectExit": 2,
      "negativeExpectOutput": "invalid config: port must be an integer"
    },
    {
      "id": "mobile-layout-r2",
      "requirement": "Checkout fits a 375px viewport",
      "kind": "manual_gate",
      "inspector": "product-owner",
      "pendingReason": "Waiting for device review"
    }
  ],
  "coupled": [
    {
      "when": ["api/openapi/**/*.yaml"],
      "require": ["src/generated/**", "docs/api.md"],
      "command": "node tests/compare-api.mjs",
      "expectOutput": "generated types and public docs match the schema"
    }
  ],
  "regressionSuite": [
    {
      "id": "cancel-during-freeze",
      "round": 2,
      "command": "go test -race -count=1 -v -run '^TestCancelDuringFreeze$' ./internal/order/...",
      "expectOutput": "--- PASS: TestCancelDuringFreeze"
    }
  ]
}
```

```sh
node "$GATE" --spec "$TASK" --base "$BASE" --preview
node "$GATE" --spec "$TASK" --record
node "$GATE" --spec "$TASK" --base "$BASE"
```

- **Preview** runs the supplied items together with recorded checks. Only preview permits an omitted negative control or pending sign-off. Add `--require-negative-controls` and `--require-signoff` to enforce both early. Preview always reports `ready: false`.
- **Record** writes the project ledger without executing commands. It adds entries by ID, preserves omitted entries and rejects replacement. Review the diff before committing. Keep test data under version control and give each test a stable entry point. Two sessions editing the ledger must merge their additions.
- **Verify** checks that the input was registered, then replays the full project matrix, including previously recorded blockers. A partial task file cannot turn off earlier checks.
- **Release** uses `--project --base "$BASE"` in a fresh checkout. It requires a clean Git state, a committed project file and at least one executable or signed check. Git history must include both the target and branch. The verifier compares the ledger with HEAD, recent ledger revisions, the merge base and ledger changes since that base. Changing a recorded command, assertion or ID fails. For a different requirement add a new ID. A breaking contract migration needs explicit project review and a policy migration.

## Writing trustworthy checks

`criteria` is nonempty. Use a unique ID per list and a nonempty requirement. Executed items and saved regressions need a command and a positive output assertion. `expectExit` defaults to 0. Use a literal or `/regex/flags` against combined stdout and stderr. Include the test name so an empty test selection fails.

Each executed criterion needs a negative command, an exact `negativeExpectExit` from 1 to 125 and a diagnostic in `negativeExpectOutput`. Use the same real tool with a known bad input. A missing tool, signal, timeout, zero exit or unrelated failure must block delivery. Do not manufacture the error message. Reviewers still need to judge whether the command tests the intended behavior.

For a signed manual gate remove `pendingReason` and supply both `signedOffBy` and `evidence`. Evidence is a review reference, not an authenticated signature. Use a new ID for each new decision. A pending and signed state together is invalid.

Use conditional top-level `coupled` rules for persistent checks. Any changed trigger, including a deletion, requires a present changed path per required glob and a passing content assertion. Criterion-level path lists are for one-off previews. A declared rule without `--base` fails.

When relocating a tool, commit the Git move and its ledger paths together. The history comparison recognizes a `node path` token only for a same-name move detected with at least 85% similarity. An exact trigger follows that move. If a directory is retired, `directory/*.ext` can become the complete list of relocated files only when every previous match moved. Review the trigger set and add coverage for future tools explicitly. Changing a diagnostic or removing a regression still fails.

Run only trusted inputs in an isolated checkout with minimal permissions. POSIX uses a shell with `pipefail`. Windows uses `cmd.exe` and needs explicit pipeline checks. Set `--timeout-ms` per command. Wait for every child process. `--snapshot`, `--check-snapshot`, `--verify-clean` and `--out` use external paths. Snapshots compare observed files and Git status before and after execution. They cannot detect a temporary change that was undone.
