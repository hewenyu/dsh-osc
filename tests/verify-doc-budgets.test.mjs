import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, run, sandbox, TEMPLATES, write } from './helpers.mjs'

describe('verify-doc-budgets', () => {
  const MANIFEST = 'scripts/governance/doc-budgets.manifest.json'
  const manifest = (dir, value) => write(dir, MANIFEST, JSON.stringify(value))

  it('passes when every budgeted document is within its ceiling', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', 'one two three four five\n')
    manifest(dir, { '// note': 'comment keys are ignored', 'AGENTS.md': 5 })
    const result = run('verify-doc-budgets.mjs', [], dir)
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /1 budgeted document\(s\) within ceiling/u)
  })

  it('negative control: fails when a document exceeds its ceiling', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', 'one two three four five six\n')
    manifest(dir, { 'AGENTS.md': 5 })
    const result = run('verify-doc-budgets.mjs', [], dir)
    assert.equal(result.code, 1)
    assert.match(result.err, /AGENTS\.md: 6 words exceeds the 5-word ceiling/u)
  })

  it('negative control: fails when a budgeted document is missing', (t) => {
    const dir = sandbox(t)
    manifest(dir, { 'docs/architecture.md': 100 })
    const result = run('verify-doc-budgets.mjs', [], dir)
    assert.equal(result.code, 1)
    assert.match(result.err, /does not exist/u)
  })

  it('counts each CJK character as a word so Chinese docs are budgeted', (t) => {
    const dir = sandbox(t)
    write(dir, 'README.md', '中文文档，七个字。 ok\n')
    manifest(dir, { 'README.md': 8 })
    assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 0, '7 Han characters + 1 token; CJK punctuation is not a word')
    manifest(dir, { 'README.md': 7 })
    const over = run('verify-doc-budgets.mjs', [], dir)
    assert.equal(over.code, 1)
    assert.match(over.err, /8 words exceeds the 7-word ceiling/u)
  })

  it('rejects invalid ceilings and escaping paths with exit 2; --list always exits 0', (t) => {
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', 'a b c\n')
    manifest(dir, { 'AGENTS.md': 0 })
    assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 2)
    manifest(dir, { '../outside.md': 10 })
    assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 2)
    manifest(dir, { 'AGENTS.md': 1 })
    const list = run('verify-doc-budgets.mjs', ['--list'], dir)
    assert.equal(list.code, 0)
    assert.match(list.out, /OVER\s+3 \/ 1/u)
  })

  it('turns filesystem errors into exit 2 instead of a stack trace', (t) => {
    const dir = sandbox(t)
    mkdirSync(join(dir, MANIFEST), { recursive: true })
    const result = run('verify-doc-budgets.mjs', [], dir)
    assert.equal(result.code, 2)
    assert.match(result.err, /cannot read manifest/u)
    assert.doesNotMatch(result.err, /\n\s+at /u)
  })

  it('accepts the shipped manifest template once the listed files exist', (t) => {
    const dir = sandbox(t)
    const template = JSON.parse(readFileSync(join(TEMPLATES, 'doc-budgets.manifest.json'), 'utf8'))
    for (const path of Object.keys(template).filter(key => !key.startsWith('//') && !key.startsWith('$') && !/[*?{}]/u.test(key))) write(dir, path, 'short\n')
    write(dir, MANIFEST, JSON.stringify(template))
    assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 0)
  })

  describe('glob default ceilings', () => {
    it('applies lowest matching glob, lets exact paths override, counts raw matches before overrides, and prints source in --list', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'one two three four five six seven\n')
      write(dir, 'docs/guide.md', 'one two three\n')
      write(dir, 'docs/deep/spec.md', 'one two\n')
      manifest(dir, {
        'AGENTS.md': 10,
        '**/AGENTS.md': 5,
        'docs/**/*.md': 6,
        'docs/deep/*.md': 4,
      })
      const ok = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(ok.code, 0, ok.err)
      assert.match(ok.out, /3 budgeted document\(s\) within ceiling/u)

      const listed = run('verify-doc-budgets.mjs', ['--list'], dir)
      assert.equal(listed.code, 0, listed.err)
      assert.match(listed.out, /docs\/guide\.md \(via docs\/\*\*\/\*\.md\)/u)
      assert.match(listed.out, /docs\/deep\/spec\.md \(via docs\/deep\/\*\.md\)/u)

      write(dir, 'docs/deep/spec.md', 'one two three four five\n')
      const over = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(over.code, 1)
      assert.match(over.err, /docs\/deep\/spec\.md: 5 words exceeds the 4-word ceiling \(via docs\/deep\/\*\.md\)/u)
    })

    it('budgets live notes via brace globs while allowing an exact legacy exception', (t) => {
      const dir = sandbox(t)
      write(dir, '.agents/notes/implemented/process/2026-01-01-legacy.md', 'word '.repeat(20))
      write(dir, '.agents/notes/proposed/feature/2026-02-01-new.md', 'word '.repeat(5))
      write(dir, '.agents/notes/archived/process/2025-01-01-old.md', 'word '.repeat(50))
      manifest(dir, {
        '.agents/notes/{proposed,implemented}/**/*.md': 10,
        '.agents/notes/implemented/process/2026-01-01-legacy.md': 25,
      })
      assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 0)
      write(dir, '.agents/notes/proposed/feature/2026-02-01-new.md', 'word '.repeat(12))
      const over = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(over.code, 1)
      assert.match(over.err, /2026-02-01-new\.md: 12 words exceeds the 10-word ceiling/u)
    })

    it('negative control: empty globs and malformed glob syntax exit 2', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'short\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/**/*.md': 100 })
      const empty = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(empty.code, 2)
      assert.match(empty.err, /glob matches no files/u)

      for (const bad of ['docs/{a,b.md', 'docs/{a,{b,c}}.md', 'docs/a}.md', 'docs/{a,}.md']) {
        manifest(dir, { [bad]: 10 })
        assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 2, `expected exit 2 for ${bad}`)
      }
    })

    it('canonicalizes relative exact paths so ./AGENTS.md overrides globs and rejects duplicate canonical aliases', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'one two three four five six seven\n')
      write(dir, 'docs/guide.md', 'one two three four five six\n')
      write(dir, 'docs/spec.md', 'one two three four five six\n')
      manifest(dir, {
        './AGENTS.md': 10,
        '**/AGENTS.md': 5,
        'docs/./guide.md': 8,
        'docs//spec.md': 8,
        'docs/**/*.md': 4,
      })
      const ok = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(ok.code, 0, ok.err)

      manifest(dir, { './AGENTS.md': 10, 'AGENTS.md': 12 })
      const dup = run('verify-doc-budgets.mjs', [], dir)
      assert.equal(dup.code, 2)
      assert.match(dup.err, /duplicates canonical manifest path/u)
    })

    it('turns unreadable directory scan errors into exit 2 instead of a stack trace', (t) => {
      if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('chmod 000 requires non-root POSIX')
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'short\n')
      const locked = join(dir, 'protected')
      mkdirSync(locked, { recursive: true })
      chmodSync(locked, 0o000)
      try {
        manifest(dir, { 'AGENTS.md': 10, '**/AGENTS.md': 5 })
        const res = run('verify-doc-budgets.mjs', [], dir)
        assert.equal(res.code, 2)
        assert.match(res.err, /cannot scan directory/u)
        assert.doesNotMatch(res.err, /\n\s+at /u)
      } finally {
        chmodSync(locked, 0o755)
      }
    })
  })

  describe('--base ceiling guard', () => {
    const seeded = (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'one two three\n')
      write(dir, 'docs/architecture.md', 'one two\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/architecture.md': 10 })
      git(dir, 'init', '-q')
      commitAll(dir, 'seed')
      return dir
    }

    it('passes an unchanged or lowered ceiling', (t) => {
      const dir = seeded(t)
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 0)
      manifest(dir, { 'AGENTS.md': 8, 'docs/architecture.md': 10 })
      const lowered = run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir)
      assert.equal(lowered.code, 0, lowered.err)
    })

    it('negative control: a raised ceiling fails unless --allow-ceiling-change', (t) => {
      const dir = seeded(t)
      manifest(dir, { 'AGENTS.md': 20, 'docs/architecture.md': 10 })
      assert.equal(run('verify-doc-budgets.mjs', [], dir).code, 0, 'without --base nothing compares ceilings')
      const raised = run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir)
      assert.equal(raised.code, 1)
      assert.match(raised.err, /AGENTS\.md: ceiling rose from 10 to 20/u)
      const allowed = run('verify-doc-budgets.mjs', ['--base', 'HEAD', '--allow-ceiling-change'], dir)
      assert.equal(allowed.code, 0, allowed.err)
      assert.match(allowed.out, /ceiling rose from 10 to 20/u)
    })

    it('preserves ceilings across tracked moves and retires a deleted directory', t => {
      const dir = seeded(t)
      git(dir, 'mv', 'docs/architecture.md', 'design.md')
      manifest(dir, { 'AGENTS.md': 10, 'design.md': 10 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 0)
      manifest(dir, { 'AGENTS.md': 10, 'design.md': 11 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 1)
      git(dir, 'rm', '-f', 'design.md')
      manifest(dir, { 'AGENTS.md': 10 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 0)
      write(dir, 'docs/current.md', 'active')
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 1)
    })

    it('negative control: removing a budgeted entry fails', (t) => {
      const dir = seeded(t)
      manifest(dir, { 'AGENTS.md': 10 })
      const removed = run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir)
      assert.equal(removed.code, 1)
      assert.match(removed.err, /docs\/architecture\.md: budgeted at 10 .* removes its entry/u)
    })

    it('compares with the merge-base, so a stale branch is not blamed for later base commits', (t) => {
      const dir = seeded(t)
      git(dir, 'checkout', '-q', '-b', 'topic')
      git(dir, 'checkout', '-q', 'main')
      manifest(dir, { 'AGENTS.md': 5, 'docs/architecture.md': 10 })
      commitAll(dir, 'main tightens AGENTS.md')
      git(dir, 'checkout', '-q', 'topic')
      const result = run('verify-doc-budgets.mjs', ['--base', 'main'], dir)
      assert.equal(result.code, 0, result.err)
    })

    it('rejects option-shaped refs, unknown refs, and a missing Git work tree with exit 2', (t) => {
      const dir = seeded(t)
      assert.equal(run('verify-doc-budgets.mjs', ['--base', '--cached'], dir).code, 2)
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'no-such-ref'], dir).code, 2)
      assert.equal(run('verify-doc-budgets.mjs', ['--allow-ceiling-change'], dir).code, 2)
      const plain = sandbox(t)
      write(plain, 'AGENTS.md', 'x\n')
      manifest(plain, { 'AGENTS.md': 10 })
      const result = run('verify-doc-budgets.mjs', ['--base', 'HEAD'], plain)
      assert.equal(result.code, 2)
      assert.match(result.err, /not one|Git work tree/u)
    })

    it('guards glob effective ceilings: catches new-file looser exact overrides, raised/removed globs, and lets deleted glob files pass', (t) => {
      const dir = sandbox(t)
      write(dir, 'AGENTS.md', 'one two\n')
      write(dir, 'docs/a.md', 'one two\n')
      write(dir, 'docs/b.md', 'one two\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/**/*.md': 20 })
      git(dir, 'init', '-q')
      commitAll(dir, 'seed globs')

      unlinkSync(join(dir, 'docs/b.md'))
      write(dir, 'docs/c.md', 'one two\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/**/*.md': 20, 'docs/c.md': 15 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 0)

      write(dir, 'docs/new.md', 'one two three\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/**/*.md': 20, 'docs/new.md': 60 })
      const bypass = run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir)
      assert.equal(bypass.code, 1)
      assert.match(bypass.err, /docs\/new\.md: effective ceiling rose from 20 \(via docs\/\*\*\/\*\.md\) to 60 \(via docs\/new\.md\)/u)

      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD', '--allow-ceiling-change'], dir).code, 0)
      write(dir, 'docs/new.md', 'word '.repeat(65))
      const stillOver = run('verify-doc-budgets.mjs', ['--base', 'HEAD', '--allow-ceiling-change'], dir)
      assert.equal(stillOver.code, 1)
      assert.match(stillOver.err, /exceeds the 60-word ceiling/u)

      write(dir, 'docs/new.md', 'short\n')
      manifest(dir, { 'AGENTS.md': 10, 'docs/**/*.md': 30 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 1)
      manifest(dir, { 'AGENTS.md': 10, 'docs/a.md': 20 })
      assert.equal(run('verify-doc-budgets.mjs', ['--base', 'HEAD'], dir).code, 1)
    })
  })
})
