import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, runUnslop, sandbox, write } from './helpers.mjs'

describe('verify-diff-hygiene (unslop)', () => {
  it('blocks @ts-ignore, unexplained suppressions, section banners, and unlinked TODOs on added diff lines while ignoring string/regex literals and legacy lines', (t) => {
    const dir = sandbox(t)
    write(dir, 'src/app.ts', [
      'const legacy = 1 // @ts-ignore',
      'export const ok = 1',
      '',
    ].join('\n'))
    git(dir, 'init', '-q')
    commitAll(dir, 'seed legacy')

    write(dir, 'src/clean.ts', [
      "const s = '@ts-ignore TODO // eslint-disable'",
      'const r = /@ts-ignore|TODO\\b/u',
      '// @ts-expect-error: upstream Node 24 type omits signal option',
      '// eslint-disable-next-line no-console -- CLI entry writes report to stdout',
      '/** Rejects placeholder lines holding only TODO/TBD. */',
      '// TODO(#42): switch to streaming output once batch API ships',
      '// Note: see .agents/notes/implemented/architecture/2026-12-25-code-first-verification-gates.md',
      'export const result = `${s} ${r.source}`',
      '',
    ].join('\n'))
    const clean = runUnslop('verify-diff-hygiene.mjs', ['--base', 'HEAD'], dir)
    assert.equal(clean.code, 0, clean.err)

    write(dir, 'src/bad.ts', [
      '// @ts-ignore',
      '// @ts-expect-error: todo',
      '// eslint-disable-next-line no-console',
      '// ====================',
      '// TODO fix later',
      'export const x = 1',
      '',
    ].join('\n'))
    const bad = runUnslop('verify-diff-hygiene.mjs', ['--base', 'HEAD', '--json'], dir)
    assert.equal(bad.code, 1)
    const parsed = JSON.parse(bad.out)
    const rules = parsed.violations.map(v => v.rule)
    assert.ok(rules.includes('banned-ts-ignore'))
    assert.ok(rules.includes('unexplained-suppression'))
    assert.ok(rules.includes('section-banner'))
    assert.ok(rules.includes('unlinked-todo'))
    assert.ok(!parsed.violations.some(v => v.file === 'src/app.ts'), 'pre-existing lines must not be flagged under --base')
  })

  it('handles Python, Go, Rust lifetimes/raw strings, and shell parameter lengths without false positives', (t) => {
    const dir = sandbox(t)
    write(dir, 'app.py', [
      'doc = """',
      '# type: ignore',
      '# TODO unlinked inside triple quote',
      '"""',
      'x = 1  # type: ignore[assignment]  # legacy plugin API returns Any',
      'y = 2  # noqa: E501',
      '',
    ].join('\n'))
    write(dir, 'main.go', [
      'package main',
      'const raw = `// @ts-ignore`',
      'func f() {} //nolint:errcheck // best-effort stderr flush',
      '',
    ].join('\n'))
    write(dir, 'lib.rs', [
      "pub fn keep<'a>(s: &'a str) -> &'a str { s }",
      'const RAW: &str = r#"// TODO not a comment"#;',
      '// Upstream SDK macro expands unused_mut on stable 1.80.',
      '#[allow(unused_mut)]',
      'pub fn run() {}',
      '',
    ].join('\n'))
    write(dir, 'run.sh', '#!/bin/sh\necho "${#VAR}"\necho "$#"\n')

    const ok = runUnslop('verify-diff-hygiene.mjs', ['--files', 'app.py', 'main.go', 'lib.rs', 'run.sh'], dir)
    assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`)

    write(dir, 'bad.py', 'a = 1  # type: ignore\nb = 2  # noqa\n')
    write(dir, 'bad.go', 'package main\nfunc g() {} //nolint\n')
    write(dir, 'bad.rs', '#[allow(dead_code)]\nfn unused() {}\n')
    const fail = runUnslop('verify-diff-hygiene.mjs', ['--files', 'bad.py', 'bad.go', 'bad.rs', '--json'], dir)
    assert.equal(fail.code, 1)
    const parsed = JSON.parse(fail.out)
    assert.equal(parsed.violations.filter(v => v.rule === 'unexplained-suppression').length, 4)
  })

  it('surfaces operational warnings and commented-out code as triage items and fails only with --strict-warnings', (t) => {
    const dir = sandbox(t)
    write(dir, 'src/triage.ts', [
      '// IMPORTANT: must call init() first',
      '// const oldVal = 123',
      'export const val = 1',
      '',
    ].join('\n'))
    const advisory = runUnslop('verify-diff-hygiene.mjs', ['--files', 'src/triage.ts', '--json'], dir)
    assert.equal(advisory.code, 0, advisory.err)
    assert.equal(JSON.parse(advisory.out).triage.length, 2)

    const strict = runUnslop('verify-diff-hygiene.mjs', ['--files', 'src/triage.ts', '--strict-warnings'], dir)
    assert.equal(strict.code, 1)
  })

  it('enforces read-only snapshots and rejects snapshots inside --root or malformed flags with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    const snap = join(outside, 'snap.json')
    write(repo, 'src/a.js', 'export const a = 1\n')
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', join(repo, 'snap.json')], repo).code, 2)
    const aliasDir = join(outside, 'repo-alias')
    symlinkSync(repo, aliasDir)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', join(aliasDir, 'snap.json')], repo).code, 2)
    const dangling = join(outside, 'dangling.json')
    symlinkSync(join(repo, 'pwn.json'), dangling)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', dangling], repo).code, 2)
    mkdirSync(join(outside, 'deep/sub'), { recursive: true })
    mkdirSync(join(outside, 'other'))
    symlinkSync(join(outside, 'other'), join(outside, 'deep/sub/dir-link'))
    symlinkSync(relative(join(outside, 'other'), join(repo, 'pwn.json')), join(outside, 'other/rel-dangling.json'))
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', join(outside, 'deep/sub/dir-link/rel-dangling.json')], repo).code, 2)
    const loop = join(outside, 'loop')
    symlinkSync(loop, loop)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', join(loop, 'sub/snap.json')], repo).code, 2)
    assert.equal(existsSync(join(repo, 'pwn.json')), false)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', snap], repo).code, 0)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--verify-clean', snap], repo).code, 0)

    write(repo, 'src/extra.js', 'export const b = 2\n')
    const dirty = runUnslop('verify-diff-hygiene.mjs', ['--verify-clean', snap], repo)
    assert.equal(dirty.code, 1)
    assert.match(dirty.err, /added: src\/extra\.js/u)

    assert.equal(runUnslop('verify-diff-hygiene.mjs', [], repo).code, 2)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--base', 'HEAD', '--files', 'src/a.js'], repo).code, 2)
  })
})
