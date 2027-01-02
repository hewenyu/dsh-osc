# Agent Note: Provide one fragmented ownership model in docs-context.mjs with advisory diff output

Status: implemented
Touches: skills/sustainable-engineering/scripts/docs-context.mjs, skills/sustainable-engineering/references/{ownership-routing,stewardship-workflows}.md, .github/docs-ownership.manifest.json, tests/docs-context.test.mjs

## Problem

Small models struggle to select the right 2–3 docs from a large repository without wasting context, while code changes to public contracts easily miss their owning docs. Putting all ownership rules into a single root manifest creates a new merge-conflict hotspot for parallel agents, and turning `git diff --name-only` into a hard CI "doc-sync" gate encourages dummy whitespace edits that falsely report documentation as synchronized.

## Decision

`skills/sustainable-engineering/scripts/docs-context.mjs` serves both minimal context selection (`--context`) and change-impact review (`--base`) from one version-1 ownership schema, plus `--check` for integrity:

- Repeatable `--manifest <file-or-glob>` merges package-local fragments (all paths relative to `--root`), enforcing globally unique `owners[].id` and union-merging matching `roles`.
- `--context` outputs deduplicated, categorized declared minimum reading lists (root-to-leaf active `AGENTS.md`, excluding packaged skill template `AGENTS.md`; `owners[].docs` including `#anchor` slices; `owners[].coupled` whole-file contracts; additive `--role` reads; pinned `owners[].read` slices), byte/word cost with dense-file guards against `maxContextWords`, and explicit `unmappedPaths`.
- `--base <git-ref>` compares `merge-base(<ref>, HEAD)` against the working tree (staged, unstaged, untracked) using both base and current manifests while keeping current required `declaredContext` separate from `base-only` `historicalCandidates` and reporting `sectionTouched` vs `fileTouched`. Output is advisory (`exit 0`); touched docs remain review candidates.
- Missing declared file/anchor targets or pinned `archived/` notes (`--check`) exit 1; invalid JSON/schema, unknown roles, empty owner scopes (without `allowEmpty: true`), or Git errors exit 2.

## Alternatives considered

- **Add a `--strict` flag that fails CI whenever a mapped doc is untouched.** Rejected: cannot distinguish internal refactors from contract changes and treats a whitespace edit as "in sync."
- **Auto-discover related notes via inbound Markdown links in v1.** Rejected: requires duplicating a Markdown parser in a standalone script, misses notes that do not link the touched file, and risks overstating completeness; pinned `read` entries plus targeted `rg` searches are deterministic and honest.
- **Add a universal `verify-doc-hygiene.mjs` with EN/ZH banned-word lists and backticked-path heuristics.** Rejected: legitimate phrases (`计划任务`, `已实现接口`, example `TODO`) and inline example paths create noisy false positives; real source file links belong in relative Markdown links checked by `verify-md-links.mjs`.

## Consequences

- Multi-agent harnesses can pass `--context` or `--base --json` directly to small models with zero dependencies.
- Package teams own their own ownership fragments without contending on a root file.
- Projects needing hard semantic sync checks for CLI flags, schemas, or org trees build source-based generators with `--check`.
