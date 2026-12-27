# Agent Note: Glob default budgets with effective-ceiling monotonicity guards

Status: implemented
Touches: skills/sustainable-engineering/scripts/verify-doc-budgets.mjs, skills/sustainable-engineering/templates/doc-budgets.manifest.json, .github/doc-budgets.manifest.json, tests/verify-doc-budgets.test.mjs

## Problem

When every standing document, subtree `AGENTS.md`, or module doc requires its own literal key in `doc-budgets.manifest.json`, parallel branches and multi-agent PRs repeatedly edit the same manifest and create merge conflicts. Adding naive glob defaults creates a subtle monotonicity bypass: if `base` sets `"docs/**/*.md": 2500`, a PR can add a new file `docs/new.md` plus a new exact key `"docs/new.md": 6000`, which a key-only diff treats as an added entry rather than a loosened ceiling.

## Decision

`verify-doc-budgets.mjs` accepts glob keys (`*`, `**`, `?`, non-nested `{a,b}`) in the same flat manifest format:

- **Precedence**: exact paths override globs; when multiple globs match a file, the lowest ceiling wins.
- **Non-empty globs**: each glob must match at least one regular file (counted before exact overrides, so `**/AGENTS.md` passes when only root `AGENTS.md` exists); zero matches exits 2.
- **Two-layer `--base` monotonicity**: (1) every key present at the merge-base must remain with a non-increasing ceiling, and (2) for every path in the union of merge-base tracked regular files, current regular files, and explicit manifest keys, the effective ceiling may not loosen or become unbudgeted. `--allow-ceiling-change` waives only policy comparison failures, never over-budget files, missing exact files, or empty globs.

## Alternatives considered

- **Key-only `--base` diff.** Rejected: misses the new-file + looser exact-override bypass (`docs/new.md: 6000` overriding `docs/**/*.md: 2500`).
- **Heuristic `git diff -M` rename tracking in `--base`.** Rejected: similarity thresholds behave inconsistently when moved files are also edited; deterministic path-policy guards plus broad default globs are more honest and predictable.
- **Separate glob-defaults section in the manifest schema.** Rejected: breaks backward compatibility with existing flat manifests for no functional gain.

## Consequences

- Parallel PRs adding `docs/*.md`, subtree `AGENTS.md`, or live `.agents/notes/{proposed,implemented}/**/*.md` are budgeted automatically without editing the manifest.
- Brownfield repositories can cap live notes immediately via a glob while pinning a legacy oversized note at its measured exact ceiling, which `--base` prevents from growing.
- `--base` guards path-based policy rather than document identity across arbitrary cross-directory renames outside configured globs; broad default globs and review cover those moves.
