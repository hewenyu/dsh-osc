---
name: sustainable-engineering
description: >-
  Use for long-lived engineering work across human and AI sessions: bootstrap a repository, implement or refactor a feature, eliminate the root cause of a bug, measure a hot path, maintain docs and decision memory, clean a diff, conduct a read-only adversarial review, verify delivery, or turn rework into regression checks. Includes 工程治理、性能优化、文档维护、说人话、代码审查、验收和复盘.
---

# Sustainable Engineering

Leave the next session enough evidence to change the system safely without this conversation. Start with the behavior someone depends on, identify who owns it, and prove what actually happens. Fix the cause even when that means changing the design. Keep ordinary fixes small.

## Choose the scope

Decide what the caller authorized before looking at a working tree. Use only the relevant sections and their linked references. Installation is one unit; a task does not require reading every manual.

| Request | Start here | Boundary |
|---|---|---|
| Explain or rewrite pasted text | [Plain language](references/plain-and-idiomatic.md) | Answer directly. No diff, scan, or file edits. |
| Edit a named document | [Writing](references/prose-unslop.md) | Only named files. Replace calques in touched paragraphs. |
| Audit or review | [Independent review](#independent-review) | Read-only. Never repair a finding in the review pass. |
| Start a project | [Repository setup](#repository-setup) | Establish a small usable baseline. |
| Build, fix, or optimize | [Understand the change](#understand-the-change) | Follow through implementation, verification and handoff. |
| Synchronize or prune docs | [Stewardship](references/stewardship-workflows.md) | One bounded diff or maintenance area. |
| Verify or investigate rework | [Acceptance](#acceptance) | Verification is read-only. Registration changes the project ledger. |

## Repository setup

Read existing instructions and follow the [adoption ladder](references/adoption-ladder.md). Use [templates](templates/) selectively. Root and subtree `AGENTS.md` contain short standing orders and actual commands. `CLAUDE.md` imports `@AGENTS.md`. Keep current contracts in module documentation, reasons and rejected alternatives in `.agents/notes/`, and repeatable checks in tests and CI. Give each fact [one home](references/information-architecture.md). Do not create placeholder policies or erase unrelated project conventions.

Run tools from the target Git root with Node.js 24+. Use the reviewed project copies under `scripts/governance/`, or set `TOOLS` to this skill's absolute `scripts` directory. Inspect commands before running them. Each script accepts `--root`, `--help`, and `--version`; exit 0 means success, 1 a violation, 2 a usage or configuration error. Use [sync-governance](scripts/sync-governance.mjs) with `--check` before an authorized `--apply`. Review changed instructions separately.

## Understand the change

1. Read the applicable standing instructions, committed `.github/acceptance.json` if present, and existing worktree changes. Confirm the real base and preserve unrelated work. Compare the original request against recorded requirements. Identify open blockers, waivers and manual approvals.
2. Start with the affected entry point and its consumers. Use [docs-context](scripts/docs-context.mjs) `--context` before work or `--base` during review, with the project's [ownership map](references/ownership-routing.md). Read mandatory instructions, relevant sections and coupled contracts. Unmapped means unknown. Split oversized tasks by responsibility without dropping required reads.
3. Query [verify-agent-notes](scripts/verify-agent-notes.mjs) `--for-paths` and search for untagged decisions. Read relevant decisions and alternatives, not every historical note. Proposals are not active rules. Record only substantial decisions using the [note lifecycle](references/agent-notes.md); archive replaced decisions together with their successors.
4. Separate observed behavior (running code and tests) from intended behavior (requirements and published contracts). Report conflicts explicitly. Reproduce the failure before changing anything. Name a real input, expected result, observable failure and the cheapest check that distinguishes them.

## Implement and measure

Trace callers, data representation, state ownership and lifetime. Remove the cause at the highest effective layer. Prefer one source of truth and explicit transitions over timing assumptions. Use existing extension points and [defensive habits](references/defensive-habits.md). Separate mechanical moves from behavioral edits. Delete obsolete internal paths. For released formats follow the [evolution policy](references/evolution-and-incidents.md); coordinate deliberate breaking changes with affected consumers.

For a hot path, follow the [performance protocol](references/performance.md). Estimate the lower bound, measure baseline and scaling, eliminate unnecessary work, compare more than one design and retain only measured wins with equivalent results. A larger timeout, higher cap or cache does not repair an inefficient algorithm.

Exercise the shipped CLI, server, loader or actual user action. Read back external state. Mock only external boundaries such as the network, clock or model. Prove the test fails for the intended reason before the fix and passes afterward. After two failed fixes, test their shared assumption before trying again.

## Keep changes coherent

Update public contracts, generated outputs and their consumers in the same change. Use [verify-diff-hygiene](scripts/verify-diff-hygiene.mjs) to find comments and suppressions. Preserve toolchain directives. Turn warnings into executable invariants before deleting them; move rationale and contracts to their owning documents. Follow [comment routing](references/comment-hygiene.md). Avoid unrelated edits and never replace a missing safeguard with prose.

Check [word budgets](scripts/verify-doc-budgets.mjs), [links](scripts/verify-md-links.mjs) and [governance](scripts/verify-governance-tree.mjs). Promote a repeated review failure to a [mechanical check](references/mechanical-enforcement.md). Freeze existing debt with [ratchet-baseline](scripts/ratchet-baseline.mjs) when needed. Prove a new violation fails without increasing allowances.

## Independent review

Use a fresh read-only perspective. Define the scope and critical invariant, then take an external `--snapshot` with [verify-review-proof](scripts/verify-review-proof.mjs). Trace the [blast radius](references/blast-radius-proof.md) across callers and persistence boundaries. Verify trusted [structured claims](references/interrogate-protocol.md) with `--verify` and `--check-snapshot`. A temporary directory does not sandbox commands. Require the specific outcome and diagnostic, not just a failing process. Label untested hypotheses separately. For a repository audit apply the [health checklist](references/review-and-audit.md).

## Acceptance

For adopted projects use [verify-acceptance](scripts/verify-acceptance.mjs). Register [requirements and counterexamples](references/acceptance-matrix-and-proof.md) with `--spec` and `--record`, review the ledger diff and commit it with the tests when authorized. Preserve earlier regressions. For repeated rework reconcile an independent session inventory with [retrospective records](references/session-retrospective-loop.md). Keep raw sessions local. For escaped incidents add a real-entry regression and a class-level guard.

Run focused tests, then the configured project checks in a clean checkout. Use the actual target ref with full Git history:

```sh
node "$TOOLS/verify-acceptance.mjs" --project --base "$BASE" --json
```

Only `ready: true` confirms recorded acceptance. Preview, a successful registration or a green unit suite cannot establish it. Check the request again for omissions.

## Output contract

Lead with the outcome, affected callers and next action. For reviews state the verdict, verified findings with locations and reproduction commands, and unresolved risks. For delivery name the revision, checks actually run, measured changes, pending approvals, waivers and untested platforms. Keep identifiers literal and use idiomatic language.
