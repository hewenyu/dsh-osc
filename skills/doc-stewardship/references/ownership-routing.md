# Ownership routing and minimal context manifests

How to structure path-to-doc ownership manifests for [`docs-context.mjs`](../scripts/docs-context.mjs) so small models receive deterministic, minimal starting context and parallel agents avoid merge conflicts.

## Why fragment manifests

Putting every team's path rules into one root `docs-ownership.manifest.json` turns that file into a merge-conflict hotspot whenever parallel branches add modules. `docs-context.mjs` solves this by accepting repeatable `--manifest <file-or-glob>` selectors:

```sh
# Single central manifest (small repositories)
node scripts/governance/docs-context.mjs --check

# Fragmented package-local manifests (parallel multi-agent repositories)
node scripts/governance/docs-context.mjs \
  --manifest 'scripts/governance/docs-ownership.manifest.json' \
  --manifest 'packages/*/docs-ownership.json' \
  --context packages/cli/src/flags.ts --role doc-steward
```

All paths inside every fragment stay relative to `--root`. Merging enforces two invariants:

- **`owners[].id` is globally unique** across all loaded fragments; duplicates fail with exit 2.
- **`roles` with the same name merge by union**, deduplicating file paths cleanly.

## Designing good owner rules

Start from [templates/docs-ownership.manifest.json](../templates/docs-ownership.manifest.json) (version 1) and check exact schema details via `docs-context.mjs --help`.

- **Map contracts, not every internal helper.** Group paths by public contract or module boundary (`cmd/**`, `packages/auth/src/**`), using `exclude` to drop test-only fixtures (`**/*_test.go`, `**/*.test.ts`) when test edits rarely imply doc changes.
- **Keep `docs`, `coupled`, and `read` distinct:**
  - `docs`: current-state documentation describing the area's behavior. Supports `path/to/doc.md#anchor` section slices so small models read and budget only the relevant heading subtree instead of a multi-thousand-word file. Listed as review candidates in `--base` mode.
  - `coupled`: plain whole-file contract targets (shared schemas, types, or manifest files; no `#anchor`, no globs) that must stay resident verbatim when editing the area to avoid coherence debt. Surfaced in `--base` under `coupledFiles`.
  - `read`: pinned rationale (architecture decision notes or postmortems); supports `#anchor` on `.md` files. Prefer `#decision` and `#alternatives-considered` slices so `Problem`, `Consequences`, and background load only on demand (L3). Never satisfies a doc-update obligation.
- **Budget the combined working set.** Set top-level or per-owner `maxContextWords` (CJK-aware deterministic size proxy with UTF-8 byte/density floors for compact files like minified JSON — never an exact LLM token count), or override with `--max-context-words <n>`. `--check` and `--context` exit `1` when exceeded; `--base` emits an advisory warning unless `--max-context-words` is passed on the CLI. Across fragments, the minimum declared top-level `maxContextWords` applies.
- **Roles only add context.** `--role doc-steward` appends role-specific guides (such as `docs/AGENTS.md`). It can never strip out root/ancestor `AGENTS.md` or mandatory `owners[].docs`.
- **Keep every declared path and anchor real — and never pin `archived/` notes.** Every file in `docs`, `coupled`, `read`, and `roles` plus every `#anchor` (supporting Setext headings and ignoring bare inline-code pseudo-headings) is verified on disk; missing targets fail `--check`, `--context`, and `--base` with exit `1`. Pinned `archived/` notes fail `--check` (exit `1`), emit a warning and stay excluded from active `readList`/budget in `--context` and `--base` `declaredContext`, and appear under `historicalCandidates` in `--base`. When a pinned `proposed/` note moves to `implemented/` or is archived, update the manifest in the same change.
- **Avoid silent empty scopes.** `--check` exits `2` if an owner's `paths` match zero current files. Set `"allowEmpty": true` only for intentionally optional packages, and inspect the printed coverage and word/byte summary.

## Interpreting output honestly

### Declared minimum context (`--context`)

- Accepts prospective file paths that do not exist yet, so an agent can compute its reading list before creating a new module.
- Emits **paths, categories, word/byte counts, line spans, and reasons** (never concatenated file contents), ordered:
  1. `instructions` — root `AGENTS.md` (with a visible warning if absent) plus active ancestor `AGENTS.md` files root-to-leaf (skipping packaged `skills/*/templates/AGENTS.md` starters).
  2. `owner-doc` — owning current-state docs (or `#anchor` slices) from all matching owners.
  3. `coupled` — whole-file coupled contracts that must remain consistent with edits.
  4. `role-read` — additional files declared for `--role`.
  5. `rationale` — pinned `read` entries from matching owners.
- **Declared, not complete:** `docs-context.mjs` never crawls every Markdown link recursively. For cross-cutting work, combine its output with decision-note path queries or targeted `rg` searches.
- **`unmappedPaths`:** explicitly lists input paths matching no owner. An unmapped path means "no ownership rule covers this path yet," never "no docs exist."

### Advisory diff report (`--base`)

- Compares `merge-base(<git-ref>, HEAD)` against the working tree (staged, unstaged, and unignored untracked files), including deletions and both sides of renames.
- Matches **base and current manifests independently**: current required `declaredContext`, `unmappedPaths`, and budget come strictly from current rules, while `base-only` (and pinned `archived/`) entries appear in `historicalCandidates` with their own word/byte totals so removed rules stay visible without inflating current working sets.
- Distinguishes `sectionTouched` vs `fileTouched` on `#anchor` doc targets so edits elsewhere in a shared Markdown file do not look like edits to the owned section. Unlike v1.0–v1.2 (file-level `touched`), `touched` now equals `sectionTouched` on anchor candidates; read `fileTouched` to check whether another section changed.
- Exits `0` even when mapped docs or coupled files are untouched (advisory reminder), unless a target/anchor is missing or `--max-context-words` was explicitly passed and exceeded. Do not wrap untouched-doc reminders as hard CI blockers — that encourages dummy whitespace edits that leave documentation wrong.
