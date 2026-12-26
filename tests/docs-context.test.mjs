import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, copyTree, git, implemented, REPO, run, runSteward, sandbox, STEWARD_TEMPLATES, TIMEOUT, write } from './helpers.mjs'

describe('docs-context (doc-stewardship)', () => {
  const DEFAULT_MANIFEST = 'scripts/governance/docs-ownership.manifest.json'
  const seedRepo = (dir) => {
    write(dir, 'AGENTS.md', '# Root rules\n')
    write(dir, 'docs/AGENTS.md', '# Doc rules\n')
    write(dir, 'docs/cli.md', '# CLI\n')
    write(dir, 'docs/architecture.md', '# Architecture\n')
    write(dir, 'packages/cli/AGENTS.md', '# CLI subtree rules\n')
    write(dir, 'packages/cli/src/flags.ts', 'export const verbose = true\n')
    write(dir, 'packages/cli/src/flags.test.ts', 'test\n')
    write(dir, 'cmd/server/main.go', 'package main\n')
    write(dir, 'internal/storage/db.go', 'package storage\n')
    write(dir, '.agents/notes/implemented/architecture/2026-11-20-cli-errors.md', implemented('Structured CLI errors'))
    write(dir, DEFAULT_MANIFEST, JSON.stringify({
      version: 1,
      roles: {
        'doc-steward': ['docs/AGENTS.md'],
      },
      owners: [
        {
          id: 'cli-contract',
          paths: ['cmd/**', 'packages/cli/src/**'],
          exclude: ['**/*_test.go', '**/*.test.ts'],
          docs: ['docs/cli.md'],
          read: ['.agents/notes/implemented/architecture/2026-11-20-cli-errors.md'],
        },
        {
          id: 'storage-engine',
          paths: ['internal/storage/**'],
          docs: ['docs/architecture.md'],
        },
      ],
    }))
  }

  it('validates the shipped ownership manifest template once referenced files exist', (t) => {
    const dir = sandbox(t)
    seedRepo(dir)
    write(dir, DEFAULT_MANIFEST, readFileSync(join(STEWARD_TEMPLATES, 'docs-ownership.manifest.json'), 'utf8'))
    const res = runSteward('docs-context.mjs', ['--check'], dir)
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /2 owner\(s\) across 1 manifest\(s\) valid/u)
  })

  it('--context computes ordered declared minimum context across Go/TS, roles, fragments, prospective files, and unmapped paths', (t) => {
    const dir = sandbox(t)
    seedRepo(dir)
    write(dir, 'docs/shared.md', '# Shared\n')
    write(dir, 'packages/cli/docs-ownership.json', JSON.stringify({
      version: 1,
      roles: { 'doc-steward': ['docs/shared.md'] },
      owners: [{ id: 'cli-extra', paths: ['packages/cli/src/**'], docs: ['docs/shared.md'] }],
    }))
    const res = runSteward('docs-context.mjs', [
      '--manifest', DEFAULT_MANIFEST,
      '--manifest', 'packages/*/docs-ownership.json',
      '--context', 'packages/cli/src/new-command.ts', 'cmd/server/main.go', 'README.md',
      '--role', 'doc-steward',
      '--json',
    ], dir)
    assert.equal(res.code, 0, res.err)
    const data = JSON.parse(res.out)
    assert.equal(data.scope, 'declared-minimum-context')
    assert.deepEqual(data.unmappedPaths, ['README.md'])
    assert.deepEqual(data.warnings, [])
    const paths = data.readList.map(item => item.path)
    assert.equal(paths[0], 'AGENTS.md')
    assert.ok(paths.indexOf('AGENTS.md') < paths.indexOf('packages/cli/AGENTS.md'))
    assert.ok(paths.indexOf('packages/cli/AGENTS.md') < paths.indexOf('docs/cli.md'))
    assert.ok(paths.includes('docs/shared.md'))
    assert.ok(paths.includes('.agents/notes/implemented/architecture/2026-11-20-cli-errors.md'))

    unlinkSync(join(dir, 'AGENTS.md'))
    const warned = runSteward('docs-context.mjs', ['--context', 'cmd/server/main.go'], dir)
    assert.equal(warned.code, 0, warned.err)
    assert.match(warned.out, /warning: root AGENTS\.md not found/u)
  })

  it('negative control: missing targets exit 1; invalid schema, duplicate ids, empty scopes, and unknown roles exit 2', (t) => {
    const dir = sandbox(t)
    seedRepo(dir)
    unlinkSync(join(dir, 'docs/cli.md'))
    const missing = runSteward('docs-context.mjs', ['--check'], dir)
    assert.equal(missing.code, 1)
    assert.match(missing.err, /missing doc "docs\/cli\.md"/u)

    write(dir, 'docs/cli.md', '# CLI\n')
    assert.equal(runSteward('docs-context.mjs', ['--context', 'cmd/server/main.go', '--role', 'ghost'], dir).code, 2)
    assert.equal(runSteward('docs-context.mjs', [], dir).code, 2)
    assert.equal(runSteward('docs-context.mjs', ['--check', '--context', 'cmd/server/main.go'], dir).code, 2)
    assert.equal(runSteward('docs-context.mjs', ['--check', '--role', 'doc-steward'], dir).code, 2)

    write(dir, 'packages/opt/docs-ownership.json', JSON.stringify({
      version: 1,
      owners: [{ id: 'optional-pkg', paths: ['packages/opt/src/**'], docs: ['docs/architecture.md'] }],
    }))
    assert.equal(runSteward('docs-context.mjs', ['--manifest', 'packages/opt/docs-ownership.json', '--check'], dir).code, 2)
    write(dir, 'packages/opt/docs-ownership.json', JSON.stringify({
      version: 1,
      owners: [{ id: 'optional-pkg', paths: ['packages/opt/src/**'], docs: ['docs/architecture.md'], allowEmpty: true }],
    }))
    const allowed = runSteward('docs-context.mjs', ['--manifest', 'packages/opt/docs-ownership.json', '--check'], dir)
    assert.equal(allowed.code, 0, allowed.err)
    assert.match(allowed.out, /allowEmpty/u)

    write(dir, 'packages/dup/docs-ownership.json', JSON.stringify({
      version: 1,
      owners: [{ id: 'cli-contract', paths: ['cmd/**'], docs: ['docs/cli.md'] }],
    }))
    const dup = runSteward('docs-context.mjs', ['--manifest', DEFAULT_MANIFEST, '--manifest', 'packages/dup/docs-ownership.json', '--check'], dir)
    assert.equal(dup.code, 2)
    assert.match(dup.err, /duplicate owner id "cli-contract"/u)

    write(dir, 'bad.json', JSON.stringify({ version: 2, owners: [{ id: 'x', paths: ['a'], docs: ['b'] }] }))
    assert.equal(runSteward('docs-context.mjs', ['--manifest', 'bad.json', '--check'], dir).code, 2)
    write(dir, 'bad.json', JSON.stringify({ version: 1, owners: [{ id: 'x', paths: ['../escape/**'], docs: ['docs/cli.md'] }] }))
    assert.equal(runSteward('docs-context.mjs', ['--manifest', 'bad.json', '--check'], dir).code, 2)
  })

  describe('--base advisory diff', () => {
    it('renders ordered declared context and role reads in default text mode (including zero-change diffs) and preserves base-only subtree instructions', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Root\n')
      write(dir, 'src/AGENTS.md', '# Src\n')
      write(dir, 'src/a.ts', 'export const a = 1\n')
      write(dir, 'other/b.ts', 'export const b = 1\n')
      write(dir, 'legacy-docs/AGENTS.md', '# Legacy docs rules\n')
      write(dir, 'legacy-docs/api.md', '# Legacy API\n')
      write(dir, 'legacy-notes/AGENTS.md', '# Legacy notes rules\n')
      write(dir, 'legacy-notes/why.md', '# Why\n')
      write(dir, 'docs/other.md', '# Other\n')
      write(dir, 'role/guide.md', '# Role guide\n')
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        roles: { steward: ['role/guide.md'] },
        owners: [
          { id: 'old', paths: ['src/**'], docs: ['legacy-docs/api.md'], read: ['legacy-notes/why.md'] },
          { id: 'other', paths: ['other/**'], docs: ['docs/other.md'] },
        ],
      }))
      git(dir, 'init', '-q')
      commitAll(dir, 'seed')

      const clean = runSteward('docs-context.mjs', ['--base', 'HEAD', '--role', 'steward'], dir)
      assert.equal(clean.code, 0, clean.err)
      assert.match(clean.out, /\[instructions\] AGENTS\.md/u)
      assert.match(clean.out, /\[role-read\] role\/guide\.md/u)

      write(dir, 'src/a.ts', 'export const a = 2\n')
      const textDiff = runSteward('docs-context.mjs', ['--base', 'HEAD', '--role', 'steward'], dir)
      assert.equal(textDiff.code, 0, textDiff.err)
      assert.ok(textDiff.out.indexOf('[instructions] AGENTS.md') !== -1)
      assert.ok(textDiff.out.indexOf('[instructions] src/AGENTS.md') < textDiff.out.indexOf('[owner-doc] legacy-docs/api.md'))
      assert.ok(textDiff.out.indexOf('[role-read] role/guide.md') !== -1)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        roles: { steward: ['role/guide.md'] },
        owners: [{ id: 'other', paths: ['other/**'], docs: ['docs/other.md'] }],
      }))
      const removedJson = runSteward('docs-context.mjs', ['--base', 'HEAD', '--role', 'steward', '--json'], dir)
      assert.equal(removedJson.code, 0, removedJson.err)
      const data = JSON.parse(removedJson.out)
      const ctxPaths = data.declaredContext.map(item => item.path)
      const candPaths = data.historicalCandidates.map(item => item.path)
      assert.ok(ctxPaths.includes('AGENTS.md'))
      assert.ok(ctxPaths.includes('src/AGENTS.md'))
      assert.ok(ctxPaths.includes('role/guide.md'))
      assert.ok(!ctxPaths.includes('legacy-docs/api.md'))
      assert.ok(!ctxPaths.includes('legacy-notes/why.md'))
      assert.ok(candPaths.includes('legacy-docs/AGENTS.md'))
      assert.ok(candPaths.includes('legacy-notes/AGENTS.md'))
      assert.ok(candPaths.includes('legacy-docs/api.md'))
      assert.ok(candPaths.includes('legacy-notes/why.md'))
      assert.ok(data.candidateWords > 0)

      unlinkSync(join(dir, 'legacy-docs/api.md'))
      const deletedBaseDoc = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(deletedBaseDoc.code, 0, deletedBaseDoc.err)
      const removedOwner = JSON.parse(deletedBaseDoc.out).affectedOwners.find(o => o.id === 'old')
      assert.equal(removedOwner.reviewCandidates[0].status, 'base-only-missing')
    })

    it('supports deleted sole manifest and deleted explicit/glob fragments in --base while still failing selectors missing on both sides', (t) => {
      const dir = sandbox(t)
      seedRepo(dir)
      write(dir, 'packages/cli/docs-ownership.json', JSON.stringify({
        version: 1,
        owners: [{ id: 'cli-frag', paths: ['packages/cli/src/**'], docs: ['docs/cli.md'] }],
      }))
      git(dir, 'init', '-q')
      commitAll(dir, 'seed manifests')

      unlinkSync(join(dir, DEFAULT_MANIFEST))
      write(dir, 'cmd/server/main.go', 'package main // changed\n')
      const soleDeleted = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(soleDeleted.code, 0, soleDeleted.err)
      const soleData = JSON.parse(soleDeleted.out)
      assert.ok(soleData.affectedOwners.some(o => o.id === 'cli-contract' && o.mappingStatus === 'removed'))

      unlinkSync(join(dir, 'packages/cli/docs-ownership.json'))
      write(dir, 'packages/cli/src/flags.ts', 'export const verbose = false\n')
      const globDeleted = runSteward('docs-context.mjs', ['--manifest', 'packages/*/docs-ownership.json', '--base', 'HEAD', '--json'], dir)
      assert.equal(globDeleted.code, 0, globDeleted.err)
      assert.ok(JSON.parse(globDeleted.out).affectedOwners.some(o => o.id === 'cli-frag' && o.mappingStatus === 'removed'))

      assert.equal(runSteward('docs-context.mjs', ['--manifest', 'never-existed.json', '--base', 'HEAD'], dir).code, 2)
    })

    it('reports untouched and whitespace-touched docs as review candidates (exit 0), handles actual git mv renames, git rm deletes, spaces, and untracked files', (t) => {
      const dir = sandbox(t)
      seedRepo(dir)
      write(dir, 'cmd/server/my tool.go', 'package main\n')
      write(dir, 'internal/storage/old.go', 'package storage\n')
      git(dir, 'init', '-q')
      commitAll(dir, 'seed')

      git(dir, 'mv', 'cmd/server/my tool.go', 'cmd/server/renamed tool.go')
      git(dir, 'rm', '-q', 'internal/storage/old.go')
      write(dir, 'docs/cli.md', '# CLI \n')
      write(dir, 'internal/storage/untracked file.go', 'package storage\n')
      write(dir, 'README.md', '# Unmapped\n')

      const res = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(res.code, 0, res.err)
      const data = JSON.parse(res.out)
      assert.equal(data.firstAdoption, false)
      assert.ok(data.changedPaths.includes('cmd/server/my tool.go'))
      assert.ok(data.changedPaths.includes('cmd/server/renamed tool.go'))
      assert.ok(data.changedPaths.includes('internal/storage/old.go'))
      assert.ok(data.changedPaths.includes('internal/storage/untracked file.go'))
      assert.ok(data.unmappedPaths.includes('README.md'))

      const cli = data.affectedOwners.find(o => o.id === 'cli-contract')
      assert.ok(cli)
      assert.equal(cli.reviewCandidates[0].path, 'docs/cli.md')
      assert.equal(cli.reviewCandidates[0].touched, true, 'whitespace-touched doc stays a review candidate')

      const storage = data.affectedOwners.find(o => o.id === 'storage-engine')
      assert.ok(storage)
      assert.equal(storage.reviewCandidates[0].touched, false)
    })

    it('reports first adoption cleanly, compares against merge-base on divergent branches, and rejects bad Git refs with exit 2', (t) => {
      const dir = sandbox(t)
      seedRepo(dir)
      unlinkSync(join(dir, DEFAULT_MANIFEST))
      git(dir, 'init', '-q')
      commitAll(dir, 'before manifest')

      write(dir, DEFAULT_MANIFEST, readFileSync(join(STEWARD_TEMPLATES, 'docs-ownership.manifest.json'), 'utf8'))
      write(dir, 'cmd/server/main.go', 'package main // v2\n')
      const first = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(first.code, 0, first.err)
      assert.equal(JSON.parse(first.out).firstAdoption, true)

      commitAll(dir, 'adopt manifest')
      git(dir, 'checkout', '-q', '-b', 'topic')
      write(dir, 'cmd/server/main.go', 'package main // topic\n')
      commitAll(dir, 'topic cli change')
      git(dir, 'checkout', '-q', 'main')
      write(dir, 'internal/storage/db.go', 'package storage // upstream\n')
      commitAll(dir, 'main storage change')
      git(dir, 'checkout', '-q', 'topic')
      const stale = runSteward('docs-context.mjs', ['--base', 'main', '--json'], dir)
      assert.equal(stale.code, 0, stale.err)
      const staleData = JSON.parse(stale.out)
      assert.deepEqual(staleData.affectedOwners.map(o => o.id), ['cli-contract'])
      assert.ok(!staleData.changedPaths.includes('internal/storage/db.go'))

      assert.equal(runSteward('docs-context.mjs', ['--base', 'no-such-ref'], dir).code, 2)
      const plain = sandbox(t)
      seedRepo(plain)
      assert.equal(runSteward('docs-context.mjs', ['--base', 'HEAD'], plain).code, 2)
    })
  })

  it('turns unreadable directory scan errors into exit 2 instead of a stack trace', (t) => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('chmod 000 requires non-root POSIX')
    const dir = sandbox(t)
    seedRepo(dir)
    const locked = join(dir, 'protected')
    mkdirSync(locked, { recursive: true })
    chmodSync(locked, 0o000)
    try {
      const res = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(res.code, 2)
      assert.match(res.err, /cannot scan directory/u)
      assert.doesNotMatch(res.err, /\n\s+at /u)
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it('standalone independence: copied doc-stewardship works without sustainable-engineering and has no cross-skill relative links', (t) => {
    const dir = sandbox(t)
    copyTree(resolve(REPO, 'skills/doc-stewardship'), join(dir, 'skills/doc-stewardship'))
    for (const rel of ['SKILL.md', 'references/stewardship-workflows.md', 'references/ownership-routing.md']) {
      const text = readFileSync(join(dir, 'skills/doc-stewardship', rel), 'utf8')
      assert.doesNotMatch(text, /\.\.\/sustainable-engineering/u, `${rel} must not link to sibling skill`)
    }
    seedRepo(dir)
    const standalone = spawnSync(process.execPath, [join(dir, 'skills/doc-stewardship/scripts/docs-context.mjs'), '--check'], { cwd: dir, encoding: 'utf8', timeout: TIMEOUT })
    assert.equal(standalone.status, 0, standalone.stderr)
    const links = run('verify-md-links.mjs', ['--root', join(dir, 'skills/doc-stewardship')], dir)
    assert.equal(links.code, 0, links.err)
  })

  describe('#anchor slicing, coupled contracts, and working-set budgets', () => {
    it('slices Markdown sections (ASCII and CJK), deduplicates overlapping word intervals, surfaces coupled contracts, and enforces maxContextWords', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Root\n\nRule.\n')
      write(dir, 'src/cli.ts', 'export const flag = true\n')
      write(dir, 'src/schema.ts', 'export interface Config { flag: boolean }\n')
      write(dir, 'docs/manual.md', [
        '# Manual',
        '',
        ...Array.from({ length: 40 }, () => 'filler'),
        '',
        '## Flags',
        '',
        'alpha beta gamma delta',
        '',
        '### 中文子节',
        '',
        '这里有几个词',
        '',
        '## Unrelated',
        '',
        ...Array.from({ length: 80 }, () => 'noise'),
        '',
      ].join('\n'))
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 120,
        owners: [
          {
            id: 'cli',
            paths: ['src/cli.ts'],
            docs: ['docs/manual.md#flags', 'docs/manual.md#中文子节'],
            coupled: ['src/schema.ts'],
          },
        ],
      }))

      const check = runSteward('docs-context.mjs', ['--check', '--json'], dir)
      assert.equal(check.code, 0, check.err)
      const checkData = JSON.parse(check.out)
      assert.ok(checkData.owners[0].contextWords < 40, `expected sliced words < 40, got ${checkData.owners[0].contextWords}`)

      const ctx = runSteward('docs-context.mjs', ['--context', 'src/cli.ts', '--json'], dir)
      assert.equal(ctx.code, 0, ctx.err)
      const ctxData = JSON.parse(ctx.out)
      assert.equal(ctxData.overBudget, false)
      assert.ok(ctxData.readList.some(item => item.category === 'coupled' && item.path === 'src/schema.ts'))
      assert.equal(ctxData.totalWords, checkData.owners[0].contextWords, 'overlapping #flags and #中文子节 must not double-count words')

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 10,
        owners: [
          {
            id: 'cli',
            maxContextWords: 60,
            paths: ['src/cli.ts'],
            docs: ['docs/manual.md#flags', 'docs/manual.md#中文子节'],
            coupled: ['src/schema.ts'],
          },
        ],
      }))
      const ownerOverrideCheck = runSteward('docs-context.mjs', ['--check', '--json'], dir)
      assert.equal(ownerOverrideCheck.code, 0, ownerOverrideCheck.err)
      assert.equal(JSON.parse(ownerOverrideCheck.out).owners[0].maxContextWords, 60)
      const ownerOverrideCtx = runSteward('docs-context.mjs', ['--context', 'src/cli.ts', '--json'], dir)
      assert.equal(ownerOverrideCtx.code, 0, ownerOverrideCtx.err)
      assert.equal(JSON.parse(ownerOverrideCtx.out).maxContextWords, 60)
      assert.equal(runSteward('docs-context.mjs', ['--check', '--max-context-words', '5'], dir).code, 1)
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/cli.ts', '--max-context-words', '5'], dir).code, 1)

      git(dir, 'init', '-q')
      commitAll(dir, 'seed')
      write(dir, 'src/cli.ts', 'export const flag = false\n')
      const diffOk = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(diffOk.code, 0, diffOk.err)
      assert.deepEqual(JSON.parse(diffOk.out).affectedOwners[0].coupledFiles, [
        { path: 'src/schema.ts', touched: false, status: 'current' },
      ])

      const diffOverCli = runSteward('docs-context.mjs', ['--base', 'HEAD', '--max-context-words', '5'], dir)
      assert.equal(diffOverCli.code, 1)
      assert.match(diffOverCli.err, /exceeds --max-context-words 5/u)
    })

    it('negative control: rejects missing anchors, invalid anchor/coupled syntax, missing coupled files, and over-budget contexts', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Root\n')
      write(dir, 'src/a.ts', 'export const a = 1\n')
      write(dir, 'docs/manual.md', '# Manual\n\n## Present\n\n' + 'word '.repeat(50) + '\n')

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/**'], docs: ['docs/manual.md#missing-section'] }],
      }))
      const badAnchor = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(badAnchor.code, 1)
      assert.match(badAnchor.err, /missing anchor "#missing-section"/u)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/**'], docs: ['src/a.ts#section'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 2)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/**'], docs: ['docs/manual.md'], coupled: ['docs/manual.md#present'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 2)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/**'], docs: ['docs/manual.md'], coupled: ['src/missing.ts'] }],
      }))
      const badCoupled = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(badCoupled.code, 1)
      assert.match(badCoupled.err, /missing coupled target "src\/missing\.ts"/u)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 10,
        owners: [{ id: 'a', paths: ['src/**'], docs: ['docs/manual.md'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 1)
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/a.ts'], dir).code, 1)
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/a.ts', '--max-context-words', '0'], dir).code, 2)

      git(dir, 'init', '-q')
      commitAll(dir, 'seed')
      write(dir, 'src/a.ts', 'export const a = 2\n')
      const baseAdvisory = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(baseAdvisory.code, 0, baseAdvisory.err)
      assert.ok(JSON.parse(baseAdvisory.out).warnings.some(w => /exceeds budget 10/u.test(w)))
    })

    it('rejects inline-code pseudo-headings, tracks sectionTouched vs fileTouched, guards dense JSON, blocks archived pins, and skips skill template AGENTS.md', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Root\n')
      write(dir, 'skills/demo/templates/AGENTS.md', '# Starter template <Project name>\n')
      write(dir, 'skills/demo/templates/agent-note.md', '# Template note\n')
      write(dir, 'src/mod.ts', 'export const ok = true\n')
      write(dir, 'data/compact.json', JSON.stringify({ items: Array.from({ length: 220 }, (_, i) => `entry-${i}`) }))
      write(dir, 'docs/spec.md', [
        '# Spec',
        '',
        '`## Fake Heading`',
        '',
        '```md',
        '## Fenced Heading',
        '```',
        '',
        '## Real `--flag` Section',
        '',
        'owned section body',
        '',
        '## Other Section',
        '',
        'unrelated body',
        '',
      ].join('\n'))
      write(dir, '.agents/notes/archived/process/2026-01-01-old.md', [
        '# Agent Note: Old',
        '',
        'Status: implemented',
        'Archived: 2026-01-02',
        '',
        '## Problem',
        '',
        'Old problem.',
        '',
        '## Decision',
        '',
        'Old decision.',
        '',
        '## Alternatives considered',
        '',
        '- **None.** Old.',
        '',
        '## Consequences',
        '',
        'Old consequence.',
        '',
      ].join('\n'))

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'fake', paths: ['src/**'], docs: ['docs/spec.md#fake-heading'] }],
      }))
      const fakeAnchor = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(fakeAnchor.code, 1)
      assert.match(fakeAnchor.err, /missing anchor "#fake-heading"/u)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'arch', paths: ['src/**'], docs: ['docs/spec.md#real---flag-section'], read: ['.agents/notes/archived/process/2026-01-01-old.md'] }],
      }))
      const archivedCheck = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(archivedCheck.code, 1)
      assert.match(archivedCheck.err, /archived note.*cannot be pinned/u)
      const archivedCtx = runSteward('docs-context.mjs', ['--context', 'src/mod.ts', '--json'], dir)
      assert.equal(archivedCtx.code, 0, archivedCtx.err)
      assert.ok(JSON.parse(archivedCtx.out).warnings.some(w => /archived note/u.test(w)))

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 200,
        owners: [{ id: 'dense', paths: ['data/**'], docs: ['docs/spec.md#real---flag-section'], coupled: ['data/compact.json'] }],
      }))
      const denseCheck = runSteward('docs-context.mjs', ['--check'], dir)
      assert.equal(denseCheck.code, 1)
      assert.match(denseCheck.err, /effective word\(s\)/u)
      const denseCtx = runSteward('docs-context.mjs', ['--context', 'data/compact.json', '--json'], dir)
      assert.equal(denseCtx.code, 1)
      const denseData = JSON.parse(denseCtx.out)
      assert.ok(denseData.totalWords < 50)
      assert.ok(denseData.totalBytes > 2000)
      assert.ok(denseData.effectiveWords > 200)
      assert.ok(denseData.warnings.some(w => /dense non-whitespace content/u.test(w) && /not exact token counts/u.test(w)))

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'spec', paths: ['src/**'], docs: ['docs/spec.md#real---flag-section'] }],
      }))
      const skipTpl = runSteward('docs-context.mjs', ['--context', 'skills/demo/templates/agent-note.md', '--json'], dir)
      assert.equal(skipTpl.code, 0, skipTpl.err)
      assert.ok(!JSON.parse(skipTpl.out).readList.some(item => item.path === 'skills/demo/templates/AGENTS.md'))

      git(dir, 'init', '-q')
      commitAll(dir, 'seed')
      write(dir, 'src/mod.ts', 'export const ok = false\n')
      write(dir, 'docs/spec.md', readFileSync(join(dir, 'docs/spec.md'), 'utf8').replace('unrelated body', 'unrelated body updated'))
      const outsideDiff = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(outsideDiff.code, 0, outsideDiff.err)
      const outsideCandidate = JSON.parse(outsideDiff.out).affectedOwners[0].reviewCandidates[0]
      assert.equal(outsideCandidate.fileTouched, true)
      assert.equal(outsideCandidate.sectionTouched, false)
      assert.equal(outsideCandidate.touched, false)

      write(dir, 'docs/spec.md', readFileSync(join(dir, 'docs/spec.md'), 'utf8').replace('owned section body', 'owned section body updated'))
      const insideDiff = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(insideDiff.code, 0, insideDiff.err)
      const insideCandidate = JSON.parse(insideDiff.out).affectedOwners[0].reviewCandidates[0]
      assert.equal(insideCandidate.fileTouched, true)
      assert.equal(insideCandidate.sectionTouched, true)
      assert.equal(insideCandidate.touched, true)
    })

    it('slices backticked Setext headings from original line and rejects bare inline-code headings', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Root\n')
      write(dir, 'src/a.ts', 'export const a = 1\n')
      write(dir, 'doc.md', [
        '[See build](#build)',
        '',
        '`Build`',
        '-----',
        '',
        'Instructions.',
        '',
        '`## Ghost`',
        '',
      ].join('\n'))
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/a.ts'], docs: ['doc.md#build'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 0)
      const ctx = runSteward('docs-context.mjs', ['--context', 'src/a.ts', '--json'], dir)
      assert.equal(ctx.code, 0, ctx.err)
      const slice = JSON.parse(ctx.out).readList.find(i => i.path === 'doc.md#build')
      assert.equal(slice.startLine, 3)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'a', paths: ['src/a.ts'], docs: ['doc.md#ghost'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 1)
    })

    it('keeps effectiveWords monotonic as reading sets grow, guards 22981-byte compact JSON, and deduplicates nested sections independently', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', '# Project\n')
      write(dir, 'src/dense.ts', 'export const d = 1\n')
      write(dir, 'src/more.ts', 'export const m = 1\n')
      write(dir, 'src/tail.ts', 'export const t = 1\n')
      write(dir, 'src/full.ts', 'export const f = 1\n')
      write(dir, 'docs/dense.md', [
        '# Doc',
        '',
        '## Dense',
        Array.from({ length: 100 }, () => 'a'.repeat(30)).join(' '),
        '## More',
        Array.from({ length: 150 }, () => 'a').join(' '),
        '## Tail',
        'alpha beta',
        '',
      ].join('\n'))
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 300,
        owners: [
          { id: 'dense', paths: ['src/dense.ts'], docs: ['docs/dense.md#dense'] },
          { id: 'more', paths: ['src/more.ts'], docs: ['docs/dense.md#more'] },
          { id: 'tail', paths: ['src/tail.ts'], docs: ['docs/dense.md#tail'] },
          { id: 'full', paths: ['src/full.ts'], docs: ['docs/dense.md'] },
        ],
      }))
      const soloDense = runSteward('docs-context.mjs', ['--context', 'src/dense.ts', '--json'], dir)
      assert.equal(soloDense.code, 1)
      const soloData = JSON.parse(soloDense.out)
      const both = runSteward('docs-context.mjs', ['--context', 'src/dense.ts', 'src/more.ts', '--json'], dir)
      assert.equal(both.code, 1)
      const bothData = JSON.parse(both.out)
      assert.ok(bothData.effectiveWords >= soloData.effectiveWords, `effectiveWords dropped from ${soloData.effectiveWords} to ${bothData.effectiveWords}`)
      assert.ok(bothData.totalWords >= soloData.totalWords)
      assert.ok(bothData.totalBytes >= soloData.totalBytes)

      const nonAdjacent = runSteward('docs-context.mjs', ['--context', 'src/dense.ts', 'src/tail.ts', '--json'], dir)
      assert.equal(nonAdjacent.code, 1)
      const nonAdjacentData = JSON.parse(nonAdjacent.out)
      assert.ok(nonAdjacentData.effectiveWords >= soloData.effectiveWords)

      const fullDoc = runSteward('docs-context.mjs', ['--context', 'src/full.ts', '--json'], dir)
      assert.equal(fullDoc.code, 1)
      const fullDocData = JSON.parse(fullDoc.out)
      assert.ok(fullDocData.effectiveWords >= nonAdjacentData.effectiveWords)

      const dup = runSteward('docs-context.mjs', ['--context', 'src/dense.ts', 'src/dense.ts', '--json'], dir)
      assert.equal(JSON.parse(dup.out).effectiveWords, soloData.effectiveWords)

      write(dir, 'data/big.json', JSON.stringify(Array.from({ length: 800 }, (_, i) => ({ code: 'S' + i, number: i }))))
      write(dir, 'src/json.ts', 'export const j = 1\n')
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        maxContextWords: 200,
        owners: [{ id: 'json', paths: ['src/json.ts'], docs: ['AGENTS.md'], coupled: ['data/big.json'] }],
      }))
      const jsonCtx = runSteward('docs-context.mjs', ['--context', 'src/json.ts', '--json'], dir)
      assert.equal(jsonCtx.code, 1)
      const jsonData = JSON.parse(jsonCtx.out)
      const bigEntry = jsonData.readList.find(i => i.path === 'data/big.json')
      assert.equal(bigEntry.words, 1)
      assert.equal(bigEntry.bytes, 22981)
      assert.ok(jsonData.effectiveWords > 200)

      write(dir, 'docs/nested.md', '# Guide\n\n## Flags\nAlpha beta\n### 选项\n中日あカ。\n## Next\nDo not count.\n')
      write(dir, 'src/nested.ts', 'export const n = 1\n')
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'nested', paths: ['src/nested.ts'], docs: ['docs/nested.md#flags', 'docs/nested.md#选项'] }],
      }))
      const nestedRes = runSteward('docs-context.mjs', ['--context', 'src/nested.ts', '--json'], dir)
      assert.equal(nestedRes.code, 0, nestedRes.err)
      const nestedData = JSON.parse(nestedRes.out)
      const flagsItem = nestedData.readList.find(i => i.path === 'docs/nested.md#flags')
      const subItem = nestedData.readList.find(i => i.path === 'docs/nested.md#选项')
      assert.equal(flagsItem.startLine, 3)
      assert.equal(flagsItem.endLine, 6)
      assert.equal(flagsItem.words, 11)
      assert.equal(subItem.startLine, 5)
      assert.equal(subItem.endLine, 6)
      assert.equal(subItem.words, 7)
      assert.equal(nestedData.totalWords, 13)
    })

    it('isolates current manifest budget/unmapped paths from base-only rules and excludes archived pins from active readList', (t) => {
      const dir = sandbox(t)
      const longDoc = `# Long\n\n${Array.from({ length: 80 }, () => 'word').join(' ')}\n`
      write(dir, 'AGENTS.md', '# Project\n')
      write(dir, 'src/AGENTS.md', '# Src\n')
      write(dir, 'legacy/AGENTS.md', '# Legacy\n')
      write(dir, 'legacy/old.md', '# Old\n')
      write(dir, 'src/a.ts', 'export const a = 1\n')
      write(dir, 'src/b.ts', 'export const b = 1\n')
      write(dir, 'docs/short.md', '# Short\nok\n')
      write(dir, 'docs/long.md', longDoc)
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'api', paths: ['src/a.ts'], docs: ['docs/long.md', 'legacy/old.md'] }],
      }))
      git(dir, 'init', '-q')
      commitAll(dir, 'seed')

      write(dir, 'src/a.ts', 'export const a = 2\n')
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [
          { id: 'api', paths: ['src/b.ts'], docs: ['docs/long.md', 'legacy/old.md'] },
          { id: 'split', paths: ['src/a.ts'], docs: ['docs/short.md'] },
        ],
      }))
      const splitCtx = JSON.parse(runSteward('docs-context.mjs', ['--context', 'src/a.ts', '--json'], dir).out)
      const splitBase = runSteward('docs-context.mjs', ['--base', 'HEAD', '--max-context-words', '25', '--json'], dir)
      assert.equal(splitBase.code, 0, splitBase.err)
      const splitBaseData = JSON.parse(splitBase.out)
      assert.equal(splitBaseData.totalWords, splitCtx.totalWords)
      assert.ok(splitBaseData.declaredContext.some(i => i.path === 'src/AGENTS.md'))
      assert.ok(!splitBaseData.declaredContext.some(i => i.path === 'legacy/AGENTS.md'))
      assert.ok(splitBaseData.declaredContext.some(i => i.path === 'docs/short.md'))
      assert.ok(!splitBaseData.declaredContext.some(i => i.path === 'docs/long.md'))
      assert.ok(splitBaseData.historicalCandidates.some(i => i.path === 'docs/long.md'))
      assert.ok(splitBaseData.historicalCandidates.some(i => i.path === 'legacy/AGENTS.md'))

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'api', maxContextWords: 1000, paths: ['src/a.ts'], docs: ['docs/long.md', 'legacy/old.md'] }],
      }))
      commitAll(dir, 'old budget 1000')
      write(dir, 'src/a.ts', 'export const a = 3\n')
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'curr', maxContextWords: 20, paths: ['src/a.ts'], docs: ['docs/long.md'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/a.ts'], dir).code, 1)
      const budgetBase = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(budgetBase.code, 0, budgetBase.err)
      const budgetBaseData = JSON.parse(budgetBase.out)
      assert.equal(budgetBaseData.maxContextWords, 20)
      assert.ok(budgetBaseData.warnings.some(w => /exceeds budget 20/u.test(w)))
      assert.equal(runSteward('docs-context.mjs', ['--base', 'HEAD', '--max-context-words', '20'], dir).code, 1)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'curr', paths: ['src/b.ts'], docs: ['docs/short.md'] }],
      }))
      const unmappedBase = JSON.parse(runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir).out)
      assert.ok(unmappedBase.unmappedPaths.includes('src/a.ts'))
      assert.ok(unmappedBase.declaredContext.some(i => i.path === 'src/AGENTS.md'))
      assert.ok(unmappedBase.historicalCandidates.some(i => i.path === 'docs/long.md'))
      assert.ok(unmappedBase.historicalCandidates.some(i => i.path === 'legacy/AGENTS.md'))

      write(dir, '.agents/notes/archived/process/2026-01-01-old.md', [
        '# Agent Note: Old',
        '',
        'Status: implemented',
        'Archived: 2026-01-02',
        '',
        '## Problem',
        '',
        'Old.',
        '',
        '## Decision',
        '',
        'Old.',
        '',
        '## Alternatives considered',
        '',
        '- **None.** Old.',
        '',
        '## Consequences',
        '',
        'Old.',
        '',
      ].join('\n'))
      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'arch', paths: ['src/a.ts'], docs: ['docs/short.md'], read: ['.agents/notes/archived/process/2026-01-01-old.md'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--check'], dir).code, 1)
      const archCtx = runSteward('docs-context.mjs', ['--context', 'src/a.ts', '--json'], dir)
      assert.equal(archCtx.code, 0, archCtx.err)
      const archCtxData = JSON.parse(archCtx.out)
      assert.ok(!archCtxData.readList.some(i => i.path.includes('archived/')))
      assert.ok(archCtxData.warnings.some(w => /archived note/u.test(w)))

      const archBase = runSteward('docs-context.mjs', ['--base', 'HEAD', '--json'], dir)
      assert.equal(archBase.code, 0, archBase.err)
      const archBaseData = JSON.parse(archBase.out)
      assert.ok(!archBaseData.declaredContext.some(i => i.path.includes('archived/')))
      assert.ok(archBaseData.historicalCandidates.some(i => i.path.includes('archived/')))

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'arch', paths: ['src/a.ts'], docs: ['docs/short.md'], read: ['.agents/notes/archived/process/2026-01-01-old.md#missing'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/a.ts'], dir).code, 1)

      write(dir, DEFAULT_MANIFEST, JSON.stringify({
        version: 1,
        owners: [{ id: 'arch', paths: ['src/a.ts'], docs: ['docs/short.md'], read: ['.agents/notes/archived/process/2026-01-01-missing.md'] }],
      }))
      assert.equal(runSteward('docs-context.mjs', ['--context', 'src/a.ts'], dir).code, 1)
    })
  })
})
