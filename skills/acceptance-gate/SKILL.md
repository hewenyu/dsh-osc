---
name: acceptance-gate
description: >-
  Use at the start of a new session in an adopted project, before claiming a task
  or PR is done ("验收", "definition of done"), and after rework or multi-agent
  session reviews ("复盘"). Record requirements and counterexamples in Git,
  replay previous failures, require diagnostic negative controls and reconcile
  retrospective records with an independent session inventory.
---

# Acceptance Gate

A new session should be able to reproduce an earlier failure without the previous conversation. Keep the executable checks in the project and run them on a clean checkout. This skill uses one standalone [Node.js 24+ script](scripts/verify-acceptance.mjs). All examples run from the target repository root. Set `GATE` to the absolute path to the installed script or the project's reviewed copy.

## Start every session

1. Read the project's `AGENTS.md` and `.github/acceptance.json`. Identify relevant requirements, open blockers, waivers and earlier counterexamples before proposing a fix.
2. Confirm the target branch and fetch enough Git history for the comparison. Reproduce the failure on the current code. Preserve the expected behavior even when the implementation changes.
3. Inspect the commands and scripts they invoke before execution. They run with the caller's permissions. A separate temporary directory does not isolate untrusted code.

## Register a task

Use the [acceptance matrix](references/acceptance-matrix-and-proof.md). List each user requirement under a stable ID, including awkward cases. Check the list against the original request with the reviewer. A tool cannot detect an ask nobody recorded.

- Exercise the real entry point. Test an invalid case and require the expected exit **and** a diagnostic identifying the failure.
- Use a pending manual gate for visual judgment, device checks or external approvals. Record the inspector, then collect sign-off and evidence.
- For linked files, specify the trigger, companion paths and a command that checks content. For every escaped failure add a regression under a new ID. Prove it fails on the faulty revision and passes on the fix.
- Register before handoff, even if the implementation still fails. Review the diff and commit the project file with the tests. Exclude raw transcripts and personal data.

```sh
node "$GATE" --spec "$TASK" --record
git diff -- .github/acceptance.json
node "$GATE" --spec "$TASK" --base "$BASE"
```

Registration writes rules without executing them. Inspect a newly created file directly if Git shows it as untracked. A later task may supply just new items. Earlier requirements, regressions and guards remain active. Use `--preview` to try provisional inputs without saving or granting readiness.

## Turn rework into project checks

Use the [retrospective protocol](references/session-retrospective-loop.md). Collect an independent inventory before reading the sessions. Reconcile each canonical session ID with an evidence record. Keep blocker IDs stable across reviews. Register open issues immediately. A P0, a repeated occurrence or three rework rounds require an executed guard or an explicit tracked waiver.

```sh
node "$GATE" --retro "$REVIEW" --inventory "$INVENTORY" --record
node "$GATE" --retro "$REVIEW" --inventory "$INVENTORY"
```

Review and commit the changed ledger. A future checkout needs neither local session files nor the previous task JSON to replay its guards.

## Release

Add a standing instruction to `AGENTS.md` to read the ledger at session start. Run the following command in CI on each PR with full history and the target commit as `BASE`. Make the job a required check in the hosting service. Run affected platform tests on each target system.

```sh
node "$GATE" --project --base "$BASE" --timeout-ms 60000 --json
```

Only a successful project run reports `ready: true`. It requires a clean Git checkout, committed rules and signed manual gates. Report the verdict first, then name the revision, commands, waived risks, outstanding checks and untested environments. Use `--help` for snapshots and reporting. Exit codes are 0 for successful operation, 1 for failed checks or drift and 2 for usage or configuration errors.
