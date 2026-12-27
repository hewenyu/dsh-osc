import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, REPO, run, sandbox, SCRIPTS, TIMEOUT, write } from './helpers.mjs'

const VALID_POSTMORTEM = `# Postmortem: Worker dropped buffered events on shutdown

Status: resolved (PR #42)

## Executive summary

Shutdown exited before draining queued events.

## Timeline

- 10:00 UTC: Alert fired for missing records.

## Root cause

Signal handler called exit before awaiting worker flush.

## Why the safety nets missed it

Unit tests mocked the child process lifecycle.

## Guardrails added

- **Test:** [worker.test.mjs](../../tests/worker.test.mjs) reproduces shutdown.
`

describe('verify-governance-tree', () => {
  it('validates AGENTS.md and CLAUDE.md delegation, rejects symlinks, missing siblings, orphans, and duplicated root rules', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n\n- **Shared state has one named owner.** Never add module-level global caches.\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'docs/AGENTS.md', '# Docs\n\n- **Use present tense.** Document current behavior only.\n')
    write(dir, 'docs/CLAUDE.md', '@AGENTS.md\n')
    const ok = run('verify-governance-tree.mjs', [], dir)
    assert.equal(ok.code, 0, ok.err)

    write(dir, 'docs/AGENTS.md', '# Docs\n\n- **Shared state has one named owner.** Never add module-level global caches.\n')
    const dup = run('verify-governance-tree.mjs', [], dir)
    assert.equal(dup.code, 1)
    assert.match(dup.err, /repeats root AGENTS\.md rule verbatim/u)

    write(dir, 'docs/AGENTS.md', '# Docs\n')
    write(dir, 'docs/CLAUDE.md', 'custom content\n')
    const badClaude = run('verify-governance-tree.mjs', [], dir)
    assert.equal(badClaude.code, 1)
    assert.match(badClaude.err, /expected "@AGENTS\.md"/u)

    unlinkSync(join(dir, 'docs/CLAUDE.md'))
    const missing = run('verify-governance-tree.mjs', [], dir)
    assert.equal(missing.code, 1)
    assert.match(missing.err, /missing sibling docs\/CLAUDE\.md/u)

    write(dir, 'orphan/CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'docs/CLAUDE.md', '@AGENTS.md\n')
    const orphan = run('verify-governance-tree.mjs', [], dir)
    assert.equal(orphan.code, 1)
    assert.match(orphan.err, /orphan CLAUDE\.md/u)

    if (process.platform !== 'win32') {
      unlinkSync(join(dir, 'orphan/CLAUDE.md'))
      unlinkSync(join(dir, 'docs/CLAUDE.md'))
      symlinkSync('AGENTS.md', join(dir, 'docs/CLAUDE.md'))
      const sym = run('verify-governance-tree.mjs', [], dir)
      assert.equal(sym.code, 1)
      assert.match(sym.err, /CLAUDE\.md is a symlink/u)
    }
  })

  it('default-excludes packaged skill templates and exits 2 when no AGENTS.md remains', (t) => {
    const dir = sandbox(t)
    write(dir, 'skills/my-skill/templates/AGENTS.md', '# Starter\n')
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 2)
    write(dir, 'AGENTS.md', '# Root\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 0)
    assert.equal(run('verify-governance-tree.mjs', ['--no-default-excludes'], dir).code, 1)
  })

  it('enforces postmortem naming, sections, real guardrail links, and inbound references', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n\nSee [postmortem](docs/postmortem/2026-01-10-shutdown-drop.md).\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'tests/worker.test.mjs', 'export {}\n')
    write(dir, 'docs/postmortem/2026-01-10-shutdown-drop.md', VALID_POSTMORTEM)
    const ok = run('verify-governance-tree.mjs', [], dir)
    assert.equal(ok.code, 0, ok.err)

    write(dir, 'docs/postmortem/2026-01-10-shutdown-drop.md', VALID_POSTMORTEM.replace('../../tests/worker.test.mjs', '../../tests/missing.test.mjs'))
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 1)

    write(dir, 'docs/postmortem/2026-01-10-shutdown-drop.md', VALID_POSTMORTEM.replace('Signal handler called exit before awaiting worker flush.', 'TODO'))
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 1)

    write(dir, 'docs/postmortem/2026-01-10-shutdown-drop.md', VALID_POSTMORTEM)
    write(dir, 'AGENTS.md', '# Root\n')
    const noInbound = run('verify-governance-tree.mjs', [], dir)
    assert.equal(noInbound.code, 1)
    assert.match(noInbound.err, /no inbound reference/u)

    write(dir, 'docs/postmortem/INDEX.md', '# Index\n')
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 1)
    assert.equal(run('verify-governance-tree.mjs', ['--postmortems', 'missing-dir'], dir).code, 2)
  })

  it('enforces append-only numeric prefix uniqueness and merge-base freeze with --allow-frozen-change override', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'migrations/0001_init.sql', 'CREATE TABLE a (id INT);\n')
    git(dir, 'init', '-q')
    commitAll(dir, 'seed')

    write(dir, 'migrations/0002_users.sql', 'CREATE TABLE users (id INT);\n')
    assert.equal(run('verify-governance-tree.mjs', ['--append-only', 'migrations', '--base', 'HEAD'], dir).code, 0)

    write(dir, 'migrations/2_roles.sql', 'CREATE TABLE roles (id INT);\n')
    const dupe = run('verify-governance-tree.mjs', ['--append-only', 'migrations', '--base', 'HEAD'], dir)
    assert.equal(dupe.code, 1)
    assert.match(dupe.err, /duplicate sequence prefix 2/u)
    unlinkSync(join(dir, 'migrations/2_roles.sql'))

    write(dir, 'migrations/0001_init.sql', 'CREATE TABLE a (id BIGINT);\n')
    const edited = run('verify-governance-tree.mjs', ['--append-only', 'migrations', '--base', 'HEAD'], dir)
    assert.equal(edited.code, 1)
    assert.match(edited.err, /append-only directory migrations forbids modifying/u)

    const waived = run('verify-governance-tree.mjs', ['--append-only', 'migrations', '--base', 'HEAD', '--allow-frozen-change'], dir)
    assert.equal(waived.code, 0, waived.err)
    assert.match(waived.out, /frozen changes allowed by --allow-frozen-change/u)
    assert.equal(run('verify-governance-tree.mjs', ['--allow-frozen-change'], dir).code, 2)
  })

  it('enforces bilingual README structural and relative-link parity', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'docs/guide.md', '# Guide\n')
    write(dir, 'README.md', '# 项目\n\n[English](README.en.md)\n\n## 安装\n\n见 [指南](docs/guide.md)。\n')
    write(dir, 'README.en.md', '# Project\n\n[中文](README.md)\n\n## Install\n\nSee [guide](docs/guide.md).\n')
    assert.equal(run('verify-governance-tree.mjs', ['--bilingual', 'README.md:README.en.md'], dir).code, 0)

    write(dir, 'README.en.md', '# Project\n\n[中文](README.md)\n\n## Install\n\n## Extra\n\nSee [guide](docs/guide.md).\n')
    const h2Mismatch = run('verify-governance-tree.mjs', ['--bilingual', 'README.md:README.en.md'], dir)
    assert.equal(h2Mismatch.code, 1)
    assert.match(h2Mismatch.err, /H2 heading count mismatch/u)

    write(dir, 'README.en.md', '# Project\n\n[中文](README.md)\n\n## Install\n\nNo link.\n')
    const linkMismatch = run('verify-governance-tree.mjs', ['--bilingual', 'README.md:README.en.md'], dir)
    assert.equal(linkMismatch.code, 1)
    assert.match(linkMismatch.err, /only in README\.md: docs\/guide\.md/u)

    assert.equal(run('verify-governance-tree.mjs', ['--bilingual', 'README.md'], dir).code, 2)
  })

  it('requires an Agent Note when adding a direct dependency across package.json, Cargo.toml, go.mod, or pyproject.toml', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'package.json', JSON.stringify({ name: 'app', dependencies: { a: '1.0.0' } }, null, 2))
    write(dir, 'go.mod', 'module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.0.0\n)\n')
    git(dir, 'init', '-q')
    commitAll(dir, 'seed')

    write(dir, 'package.json', JSON.stringify({ name: 'app', dependencies: { a: '1.0.0', b: '2.0.0' } }, null, 2))
    write(dir, 'go.mod', 'module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.0.0\n\tgithub.com/c/d v1.0.0 // indirect\n)\n')
    const fail = run('verify-governance-tree.mjs', ['--base', 'HEAD'], dir)
    assert.equal(fail.code, 1)
    assert.match(fail.err, /package\.json: b/u)
    assert.doesNotMatch(fail.err, /github\.com\/c\/d/u)

    assert.equal(run('verify-governance-tree.mjs', ['--base', 'HEAD', '--no-dep-note-check'], dir).code, 0)
    write(dir, '.agents/notes/proposed/architecture/2026-12-25-add-b.md', '# Agent Note: Add b\n')
    assert.equal(run('verify-governance-tree.mjs', ['--base', 'HEAD'], dir).code, 0)
  })

  it('detects mixed move-and-behavior renames with --check-change-face while allowing pure moves', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Root\n')
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    const lines = Array.from({ length: 20 }, (_, i) => `export function fn${i}() { return ${i} }`).join('\n')
    write(dir, 'src/old.js', `import { a } from './a.js'\n${lines}\n`)
    git(dir, 'init', '-q')
    commitAll(dir, 'seed')

    git(dir, 'mv', 'src/old.js', 'src/new.js')
    write(dir, 'src/new.js', `import { a } from '../a.js'\n${lines}\n`)
    assert.equal(run('verify-governance-tree.mjs', ['--base', 'HEAD', '--check-change-face'], dir).code, 0)

    const mutated = lines.replace('return 0', 'return 999').replace('return 1', 'return 888').replace('return 2', 'return 777')
    write(dir, 'src/new.js', `import { a } from '../a.js'\n${mutated}\n`)
    const mixed = run('verify-governance-tree.mjs', ['--base', 'HEAD', '--check-change-face'], dir)
    assert.equal(mixed.code, 1)
    assert.match(mixed.err, /mixed change face/u)

    assert.equal(run('verify-governance-tree.mjs', ['--check-change-face'], dir).code, 2)
    assert.equal(run('verify-governance-tree.mjs', ['--base', 'HEAD', '--min-move-similarity', '90'], dir).code, 2)
  })

  it('checks live path, glob, script, flag, and package.json script references in AGENTS.md and --check-refs targets', (t) => {
    const dir = sandbox(t)
    write(dir, 'package.json', JSON.stringify({ name: 'demo', scripts: { build: 'echo ok' } }, null, 2))
    write(dir, 'packages/web/package.json', JSON.stringify({ name: 'web', scripts: { bundle: 'echo ok' } }, null, 2))
    write(dir, 'packages/web/scripts/web-build.mjs', [
      "import { parseArgs } from 'node:util'",
      "const { values } = parseArgs({ options: { minify: { type: 'boolean' } } })",
      'console.log(values.minify)',
      '',
    ].join('\n'))
    write(dir, 'scripts/check.mjs', [
      "import { execFileSync } from 'node:child_process'",
      "import { parseArgs } from 'node:util'",
      "const { values } = parseArgs({ options: { strict: { type: 'boolean' }, 'for-paths': { type: 'string' } } })",
      "if (values.strict) execFileSync('git', ['diff', '--cached'])",
      '',
    ].join('\n'))
    write(dir, 'scripts/dyn.mjs', [
      "import { parseArgs } from 'node:util'",
      'const sharedOpts = {}',
      'parseArgs({ options: { ...sharedOpts } })',
      '',
    ].join('\n'))
    write(dir, 'src/sub/app.ts', 'export const ok = true\n')
    write(dir, 'tests/app.test.mjs', 'export {}\n')
    write(dir, 'docs/guide.md', '# Guide\n\nSee `src/sub/app.ts:1`, `scripts/check.mjs`, and [postmortem](postmortem/2026-01-10-old.md).\n')
    write(dir, 'docs/postmortem/2026-01-10-old.md', VALID_POSTMORTEM.replaceAll('worker.test.mjs', 'app.test.mjs').replace('Shutdown exited before draining queued events.', 'Shutdown exited in `src/deleted/file.ts` before draining queued events.'))
    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      'Run `npm run build`, `node scripts/check.mjs --strict --for-paths src/sub`, `node scripts/dyn.mjs --custom-flag`, and check `src/sub/`, `src/sub/app.ts:1`, `tests/*.test.mjs`, and `docs/guide.md`.',
      '',
      '```sh',
      'node scripts/check.mjs --strict --for-paths src/sub',
      'npm run build',
      'cd packages/web',
      'node scripts/web-build.mjs --minify',
      'npm run bundle',
      '```',
      '',
      'Ignore placeholder `src/<name>.ts`, external `github.com/org/repo.git`, and postmortem history.',
      '',
    ].join('\n'))
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')

    const ok = run('verify-governance-tree.mjs', ['--check-refs', 'docs/**/*.md'], dir)
    assert.equal(ok.code, 0, ok.err)
    assert.match(ok.err, /skipped static check for "--custom-flag"/u)

    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      'Stale file `src/sub/deleted.ts:10`, stale dir `packages/removed/`, stale glob `src/*.nonexistent.ts`.',
      '',
      '```sh',
      'node scripts/missing.mjs',
      'node scripts/check.mjs --removed-flag',
      'node scripts/check.mjs --cached',
      'node scripts/check.mjs --for-path src/sub',
      'npm run old-script',
      'cd packages/web && npm run missing-bundle',
      '```',
      '',
    ].join('\n'))
    const stale = run('verify-governance-tree.mjs', [], dir)
    assert.equal(stale.code, 1)
    assert.match(stale.err, /missing path "src\/sub\/deleted\.ts"/u)
    assert.match(stale.err, /missing directory "packages\/removed\/"/u)
    assert.match(stale.err, /matches zero files/u)
    assert.match(stale.err, /missing script "scripts\/missing\.mjs"/u)
    assert.match(stale.err, /unknown flag "--removed-flag"/u)
    assert.match(stale.err, /unknown flag "--cached"/u)
    assert.match(stale.err, /unknown flag "--for-path"/u)
    assert.match(stale.err, /missing package\.json script "old-script"/u)
    assert.match(stale.err, /missing package\.json script "missing-bundle"/u)

    assert.equal(run('verify-governance-tree.mjs', ['--no-ref-check'], dir).code, 0)
    assert.equal(run('verify-governance-tree.mjs', ['--no-ref-check', '--check-refs', 'docs/guide.md'], dir).code, 2)
    assert.equal(run('verify-governance-tree.mjs', ['--check-refs', 'docs/nope.md'], dir).code, 2)
    assert.equal(run('verify-governance-tree.mjs', ['--check-refs', 'docs/*.nope'], dir).code, 2)
  })

  it('only hard-fails flags backed by a single static util.parseArgs definition and isolates subshell cwd', (t) => {
    const dir = sandbox(t)
    write(dir, 'scripts/computed.mjs', [
      "import { parseArgs } from 'node:util'",
      "const flag = '--strict'",
      "const { values } = parseArgs({ options: { [flag.slice(2)]: { type: 'boolean' } } })",
      'if (!values.strict) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'scripts/shorthand.mjs', [
      "import { parseArgs } from 'node:util'",
      "const strict = { type: 'boolean' }",
      'const { values } = parseArgs({ options: { strict } })',
      'if (!values.strict) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'scripts/spread.mjs', [
      "import { parseArgs } from 'node:util'",
      "const base = { strict: { type: 'boolean' } }",
      'const { values } = parseArgs({ options: { ...base } })',
      'if (!values.strict) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'scripts/multi.mjs', [
      "import { parseArgs } from 'node:util'",
      "const a = parseArgs({ strict: false, options: { first: { type: 'boolean' } } })",
      "const b = parseArgs({ options: { second: { type: 'boolean' } } })",
      'if (!a.values.first && !b.values.second) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'scripts/custom.mjs', [
      "const allowed = new Set(['--help', '--dynamic'])",
      'function parseArgs(argv) {',
      "  if (argv.includes('--help')) return { help: true }",
      '  for (const arg of argv) if (!allowed.has(arg)) throw new Error(`unknown ${arg}`)',
      '  return {}',
      '}',
      'parseArgs(process.argv.slice(2))',
      '',
    ].join('\n'))
    write(dir, 'scripts/neg.mjs', [
      "import { parseArgs } from 'node:util'",
      "parseArgs({ allowNegative: true, options: { color: { type: 'boolean' }, config: { type: 'string' } } })",
      '',
    ].join('\n'))
    write(dir, 'scripts/pre-exit.mjs', [
      "import { parseArgs } from 'node:util'",
      "if (process.argv.includes('--version')) { console.log('1.0'); process.exit(0) }",
      "console.log(parseArgs({ options: { strict: { type: 'boolean' } } }).values.strict)",
      '',
    ].join('\n'))
    write(dir, 'scripts/pre-filter.mjs', [
      "import { parseArgs } from 'node:util'",
      "if (process.argv.includes('--verbose')) console.log('verbose')",
      "const args = process.argv.slice(2).filter(arg => arg !== '--verbose')",
      "console.log(parseArgs({ args: args, options: { strict: { type: 'boolean' } } }).values.strict)",
      '',
    ].join('\n'))
    write(dir, 'scripts/direct-args.mjs', [
      "import { parseArgs } from 'node:util'",
      'const args = process.argv.slice(2)',
      "const { values } = parseArgs({ args: args, options: { strict: { type: 'boolean' } } })",
      'if (!values.strict) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'packages/web/build.mjs', 'export {}\n')
    write(dir, 'check.mjs', 'export {}\n')
    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'node scripts/computed.mjs --strict',
      'node scripts/shorthand.mjs --strict',
      'node scripts/spread.mjs --strict',
      'node scripts/multi.mjs --second',
      'node scripts/custom.mjs --dynamic',
      'node scripts/neg.mjs --no-color',
      'node scripts/pre-exit.mjs --version',
      'node scripts/pre-filter.mjs --verbose --strict',
      'node scripts/direct-args.mjs --strict',
      '(cd packages/web && node build.mjs)',
      'node check.mjs',
      'cd packages/web && node build.mjs',
      '```',
      '',
    ].join('\n'))
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')

    const execNode = (script, args, cwd = dir) => {
      const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', timeout: TIMEOUT })
      return { code: r.status, out: r.stdout, err: r.stderr }
    }
    assert.equal(execNode('scripts/computed.mjs', ['--strict']).code, 0)
    assert.equal(execNode('scripts/shorthand.mjs', ['--strict']).code, 0)
    assert.equal(execNode('scripts/spread.mjs', ['--strict']).code, 0)
    assert.equal(execNode('scripts/multi.mjs', ['--second']).code, 0)
    assert.equal(execNode('scripts/custom.mjs', ['--dynamic']).code, 0)
    assert.equal(execNode('scripts/neg.mjs', ['--no-color']).code, 0)
    assert.notEqual(execNode('scripts/neg.mjs', ['--no-config']).code, 0)
    assert.equal(execNode('scripts/pre-exit.mjs', ['--version']).code, 0)
    assert.equal(execNode('scripts/pre-filter.mjs', ['--verbose', '--strict']).code, 0)
    assert.equal(execNode('scripts/direct-args.mjs', ['--strict']).code, 0)

    const ok = run('verify-governance-tree.mjs', [], dir)
    assert.equal(ok.code, 0, ok.err)
    assert.match(ok.err, /skipped static check for "--strict" on scripts\/computed\.mjs/u)
    assert.match(ok.err, /skipped static check for "--strict" on scripts\/shorthand\.mjs/u)
    assert.match(ok.err, /skipped static check for "--strict" on scripts\/spread\.mjs/u)
    assert.match(ok.err, /skipped static check for "--second" on scripts\/multi\.mjs/u)
    assert.match(ok.err, /skipped static check for "--dynamic" on scripts\/custom\.mjs/u)
    assert.match(ok.err, /skipped static check for "--version" on scripts\/pre-exit\.mjs/u)
    assert.match(ok.err, /skipped static check for "--verbose" on scripts\/pre-filter\.mjs/u)
    assert.doesNotMatch(ok.err, /direct-args\.mjs/u)

    write(dir, 'scripts/static.mjs', [
      "import { parseArgs } from 'node:util'",
      "const { values } = parseArgs({ options: { strict: { type: 'boolean' } } })",
      'if (!values.strict) process.exit(1)',
      '',
    ].join('\n'))
    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'node scripts/static.mjs --strict',
      'node scripts/static.mjs --stric',
      'node scripts/direct-args.mjs --stric',
      'node scripts/neg.mjs --no-config',
      'node scripts/neg.mjs --no-color',
      '(cd packages/web && node build.mjs)',
      'node check.mjs',
      'node packages/web/missing.mjs',
      'echo "$(cd packages/web && node build.mjs)"',
      'node check.mjs',
      '```',
      '',
    ].join('\n'))
    const bad = run('verify-governance-tree.mjs', [], dir)
    assert.equal(bad.code, 1)
    assert.doesNotMatch(bad.err, /unknown flag "--strict"/u)
    assert.match(bad.err, /command passes unknown flag "--stric" to scripts\/static\.mjs/u)
    assert.match(bad.err, /command passes unknown flag "--stric" to scripts\/direct-args\.mjs/u)
    assert.match(bad.err, /command passes unknown flag "--no-config" to scripts\/neg\.mjs/u)
    assert.doesNotMatch(bad.err, /unknown flag "--no-color"/u)
    assert.match(bad.err, /missing script "packages\/web\/missing\.mjs"/u)

    const subshellRun = spawnSync('sh', ['-e', '-c', '(cd packages/web && node build.mjs)\nnode check.mjs'], {
      cwd: dir, encoding: 'utf8', timeout: TIMEOUT,
    })
    assert.equal(subshellRun.status, 0, subshellRun.stderr)

    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'if [ -d packages/web ]; then',
      '  cd packages/web && node build.mjs',
      'fi',
      'node check.mjs',
      '```',
      '',
    ].join('\n'))
    const compoundOk = run('verify-governance-tree.mjs', [], dir)
    assert.equal(compoundOk.code, 0, compoundOk.err)
    assert.match(compoundOk.err, /skipped cwd-relative command checks after conditional cd/u)

    write(dir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'cd packages/web && node missing-sub.mjs',
      'node check.mjs',
      '```',
      '',
    ].join('\n'))
    assert.equal(run('verify-governance-tree.mjs', [], dir).code, 1)

    const realDir = sandbox(t)
    write(realDir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --for-paths AGENTS.md',
      '```',
      '',
    ].join('\n'))
    write(realDir, 'CLAUDE.md', '@AGENTS.md\n')
    write(realDir, 'skills/sustainable-engineering/scripts/verify-agent-notes.mjs', readFileSync(join(SCRIPTS, 'verify-agent-notes.mjs'), 'utf8'))
    assert.equal(run('verify-governance-tree.mjs', [], realDir).code, 0)

    const repoCheckOk = run('verify-governance-tree.mjs', ['--root', REPO, '--check-refs', 'README.md', '--check-refs', 'README.en.md'], REPO)
    assert.equal(repoCheckOk.code, 0, repoCheckOk.err)
    assert.equal(repoCheckOk.err, '', `unexpected advisories on repo READMEs: ${repoCheckOk.err}`)

    write(realDir, 'AGENTS.md', [
      '# Root',
      '',
      '```sh',
      'node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --for-path AGENTS.md',
      'node skills/sustainable-engineering/scripts/verify-agent-notes.mjs --cached',
      '```',
      '',
    ].join('\n'))
    const realBad = run('verify-governance-tree.mjs', [], realDir)
    assert.equal(realBad.code, 1)
    assert.match(realBad.err, /unknown flag "--for-path"/u)
    assert.match(realBad.err, /unknown flag "--cached"/u)

    write(realDir, 'AGENTS.md', '# Root\n')
    write(realDir, 'README.md', '# Demo\n\nSee `<repo>/docs/example.md` and `docs/actually-missing.md`.\n')
    const readmeBad = run('verify-governance-tree.mjs', ['--no-ref-check'], realDir)
    assert.equal(readmeBad.code, 0)
    const readmeRefFail = run('verify-governance-tree.mjs', ['--check-refs', 'README.md'], realDir)
    assert.equal(readmeRefFail.code, 1)
    assert.doesNotMatch(readmeRefFail.err, /<repo>\/docs\/example\.md/u)
    assert.match(readmeRefFail.err, /missing path "docs\/actually-missing\.md"/u)

    const ratchetDir = sandbox(t)
    const ratchetGuard = '[ ! -f scripts/governance/ratchet.config.json ] && [ ! -f scripts/governance/ratchet.baseline.json ] || node scripts/governance/ratchet-baseline.mjs'
    write(ratchetDir, 'CLAUDE.md', '@AGENTS.md\n')
    write(ratchetDir, 'examples/demo/ratchet.config.json', '{}\n')
    write(ratchetDir, 'packages/web/ratchet.baseline.json', '{}\n')
    write(ratchetDir, 'AGENTS.md', `# Root\n\n\`\`\`sh\n${ratchetGuard}\n\`\`\`\n`)
    assert.equal(run('verify-governance-tree.mjs', [], ratchetDir).code, 0)
    write(ratchetDir, 'AGENTS.md', '# Root\n\n```sh\nnode scripts/governance/ratchet-baseline.mjs --config examples/demo/ratchet.config.json\n```\n')
    assert.equal(run('verify-governance-tree.mjs', [], ratchetDir).code, 1)
    write(ratchetDir, 'AGENTS.md', `# Root\n\n\`\`\`sh\n${ratchetGuard}\n\`\`\`\n`)
    write(ratchetDir, 'scripts/governance/ratchet.config.json', '{}\n')
    assert.equal(run('verify-governance-tree.mjs', [], ratchetDir).code, 1)
  })
})
