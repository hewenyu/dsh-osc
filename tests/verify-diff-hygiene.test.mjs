import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, runUnslop, sandbox, write } from './helpers.mjs'

describe('verify-diff-hygiene (unslop)', () => {
  it('fails on every source comment outside the toolchain allowlist, ignores string and regex literals, and never scans Markdown', (t) => {
    const dir = sandbox(t)
    write(dir, 'src/clean.ts', [
      "const s = '// not a comment'",
      'const r = /\\/\\/ also not a comment/u',
      '// prettier-ignore',
      '/// <reference types="node" />',
      '/* @__PURE__ */ const pure = () => 1',
      'export const ok = `${s} ${r.source} ${pure()}`',
      '',
    ].join('\n'))
    write(dir, 'docs/notes.md', '# Title\n\n<!-- hidden -->\n\nText with a // inside.\n')

    const clean = runUnslop('verify-diff-hygiene.mjs', ['--json'], dir)
    assert.equal(clean.code, 0, `${clean.out}${clean.err}`)
    assert.deepEqual(JSON.parse(clean.out).violations, [])

    write(dir, 'src/bad.ts', [
      '// plain narration of the next line',
      '// TODO fix later',
      '// ====================',
      '// IMPORTANT: call init() first',
      '// const old = 1',
      '// @ts-ignore',
      '// @ts-expect-error: todo',
      'export const x = 1',
      '',
    ].join('\n'))

    const bad = runUnslop('verify-diff-hygiene.mjs', ['--json'], dir)
    assert.equal(bad.code, 1)
    const parsed = JSON.parse(bad.out)
    const rules = parsed.violations.map(v => v.rule)
    assert.ok(rules.includes('banned-ts-ignore'))
    assert.ok(rules.includes('unexplained-suppression'))
    assert.equal(rules.filter(rule => rule === 'comment').length, 5)
    assert.ok(!parsed.violations.some(v => v.file.endsWith('.md')), 'Markdown is out of scope')

    const human = runUnslop('verify-diff-hygiene.mjs', [], dir)
    assert.equal(human.code, 1)
    assert.match(human.err, /blocking finding\(s\)/u)
  })

  it('keeps toolchain directives and explained suppressions across Python, Go, Rust lifetimes, shell, YAML, Ruby, and version headers', (t) => {
    const dir = sandbox(t)
    write(dir, 'app.py', [
      '# -*- coding: utf-8 -*-',
      'doc = """',
      '# type: ignore',
      '# TODO inside a triple-quoted string',
      '"""',
      'x = 1  # type: ignore[assignment]  # legacy plugin API returns Any',
      'y = 2  # noqa: E501',
      '',
    ].join('\n'))
    write(dir, 'main.go', [
      'package main',
      '',
      'import _ "embed"',
      '',
      '//go:embed data.txt',
      'var data string',
      '',
      'const raw = `// not a comment`',
      '',
      'func f() {} //nolint:errcheck // best-effort stderr flush',
      '',
    ].join('\n'))
    write(dir, 'lib.rs', [
      "pub fn keep<'a>(s: &'a str) -> &'a str { s }",
      'const RAW: &str = r#"// TODO not a comment"#;',
      '',
    ].join('\n'))
    write(dir, 'run.sh', '#!/bin/sh\n#SBATCH --job-name=demo\necho "$#"\necho "${#VAR}"\n')
    write(dir, 'conf.yml', '# yaml-language-server: $schema=./schema.json\nkey: value\n')
    write(dir, 'entry.mjs', '// unslop v1.2.3\nexport const a = 1\n')
    write(dir, 'hooks.rb', '# frozen_string_literal: true\nputs 1\n')

    const ok = runUnslop('verify-diff-hygiene.mjs', ['--json'], dir)
    assert.equal(ok.code, 0, `${ok.out}${ok.err}`)

    write(dir, 'bad.py', 'a = 1  # type: ignore\nb = 2  # noqa\nc = 3  # just prose\n')
    write(dir, 'bad.go', 'package main\nfunc g() {} //nolint\n')
    write(dir, 'bad.rs', '#[allow(dead_code)]\nfn unused() {}\n')

    const fail = runUnslop('verify-diff-hygiene.mjs', ['--json'], dir)
    assert.equal(fail.code, 1)
    const parsed = JSON.parse(fail.out)
    assert.equal(parsed.violations.filter(v => v.rule === 'unexplained-suppression').length, 4)
    assert.equal(parsed.violations.filter(v => v.rule === 'comment').length, 1)
  })

  it('scans the whole repository by default, narrows to added lines under --base, and to named files under --files', (t) => {
    const dir = sandbox(t)
    write(dir, 'src/app.ts', 'const legacy = 1 // @ts-ignore\n// legacy narration\nexport const ok = 1\n')
    git(dir, 'init', '-q')
    commitAll(dir, 'seed legacy')
    write(dir, 'src/new.ts', '// fresh narration\nexport const n = 1\n')

    const base = runUnslop('verify-diff-hygiene.mjs', ['--base', 'HEAD', '--json'], dir)
    assert.equal(base.code, 1)
    assert.deepEqual([...new Set(JSON.parse(base.out).violations.map(v => v.file))], ['src/new.ts'])

    const whole = runUnslop('verify-diff-hygiene.mjs', ['--json'], dir)
    assert.equal(whole.code, 1)
    assert.ok(JSON.parse(whole.out).violations.some(v => v.file === 'src/app.ts'))

    const named = runUnslop('verify-diff-hygiene.mjs', ['--files', 'src/app.ts', '--json'], dir)
    assert.equal(named.code, 1)
    assert.ok(JSON.parse(named.out).violations.every(v => v.file === 'src/app.ts'))
  })

  it('keeps extra directives passed through --allow and rejects an invalid pattern with exit 2', (t) => {
    const dir = sandbox(t)
    write(dir, 'src/a.ts', '// custom-keep: required by the codegen step\nexport const a = 1\n')
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--json'], dir).code, 1)
    const allowed = runUnslop('verify-diff-hygiene.mjs', ['--allow', '^custom-keep:', '--json'], dir)
    assert.equal(allowed.code, 0, `${allowed.out}${allowed.err}`)
    const invalid = runUnslop('verify-diff-hygiene.mjs', ['--allow', '([', '--json'], dir)
    assert.equal(invalid.code, 2)
    assert.match(invalid.err, /not a valid regular expression/u)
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

    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--snapshot', snap, '--verify-clean', snap], repo).code, 2)
    assert.equal(runUnslop('verify-diff-hygiene.mjs', ['--base', 'HEAD', '--files', 'src/a.js'], repo).code, 2)
  })
})
