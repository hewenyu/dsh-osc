import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, run, sandbox, write } from './helpers.mjs'

describe('verify-md-links', () => {
  const docs = (dir) => {
    write(dir, 'README.md', '# Project\n\nSee [arch](docs/architecture.md#data-flow), [notes](.agents/notes/), [web](https://example.com), and [self](#project).\n\n```md\n[ignored](missing-in-fence.md)\n```\n\nInline `[ignored](missing-inline.md)` too.\n')
    write(dir, 'docs/architecture.md', '# Architecture\n\n## Data flow\n\n## Data flow\n\n<a id="Custom-Anchor"></a>\n\n[dup](#data-flow-1) [custom](#custom-anchor) [up](../README.md)\n\n[ref]: ../README.md\n')
    mkdirSync(join(dir, '.agents/notes'), { recursive: true })
  }
  const check = (dir, ...args) => run('verify-md-links.mjs', args, dir)

  it('passes when every relative link and anchor resolves', (t) => {
    const dir = sandbox(t)
    docs(dir)
    const result = check(dir)
    assert.equal(result.code, 0, result.err)
  })

  it('negative control: fails on a missing file target', (t) => {
    const dir = sandbox(t)
    docs(dir)
    write(dir, 'docs/guide.md', 'Read [the plan](plan.md).\n')
    const result = check(dir)
    assert.equal(result.code, 1)
    assert.match(result.err, /docs\/guide\.md:1: plan\.md -> missing docs\/plan\.md/u)
  })

  it('negative control: fails on a missing heading anchor unless --no-anchors', (t) => {
    const dir = sandbox(t)
    docs(dir)
    write(dir, 'docs/guide.md', 'See [flow](architecture.md#control-flow).\n')
    const result = check(dir)
    assert.equal(result.code, 1)
    assert.match(result.err, /no heading or anchor "#control-flow"/u)
    assert.equal(check(dir, '--no-anchors').code, 0)
  })

  it('--exclude skips matching files', (t) => {
    const dir = sandbox(t)
    docs(dir)
    write(dir, 'templates/AGENTS.md', '[placeholder](docs/owning-home.md)\n')
    assert.equal(check(dir).code, 1)
    assert.equal(check(dir, '--exclude', 'templates/**').code, 0)
  })

  it('default-excludes named sustainable-engineering templates visibly, while keeping inbound targets and unrelated templates checked', (t) => {
    const dir = sandbox(t)
    docs(dir)
    write(dir, 'README.md', '# Project\n\nSee [tpl](skills/sustainable-engineering/templates/AGENTS.md).\n')
    write(dir, 'skills/sustainable-engineering/templates/AGENTS.md', '[placeholder](docs/missing.md)\n')
    write(dir, '.agents/skills/sustainable-engineering/templates/docs-AGENTS.md', '[placeholder](../.agents/notes/README.md)\n')

    const walked = check(dir)
    assert.equal(walked.code, 0, walked.err)
    assert.match(walked.out, /2 default-excluded template file\(s\)/u)

    git(dir, 'init', '-q')
    commitAll(dir, 'seed')
    const listed = check(dir)
    assert.equal(listed.code, 0, listed.err)
    assert.match(listed.out, /2 default-excluded template file\(s\)/u)

    const optOut = check(dir, '--no-default-excludes')
    assert.equal(optOut.code, 1)
    assert.match(optOut.err, /skills\/sustainable-engineering\/templates\/AGENTS\.md:1:/u)
    assert.match(optOut.err, /\.agents\/skills\/sustainable-engineering\/templates\/docs-AGENTS\.md:1:/u)
    assert.equal(check(dir, '--no-default-excludes', '--exclude', '**/templates/**').code, 0)
  })

  it('negative control: unrelated skill templates, copied root templates, broken inbound links, and template-only scans fail', (t) => {
    const other = sandbox(t)
    docs(other)
    write(other, 'skills/other-skill/templates/AGENTS.md', '[broken](docs/missing.md)\n')
    assert.equal(check(other).code, 1)
    assert.match(check(other).err, /skills\/other-skill\/templates\/AGENTS\.md:1:/u)

    const copied = sandbox(t)
    docs(copied)
    write(copied, 'AGENTS.md', '[broken](docs/missing.md)\n')
    assert.equal(check(copied).code, 1)
    assert.match(check(copied).err, /AGENTS\.md:1:/u)

    const inbound = sandbox(t)
    write(inbound, 'README.md', '[gone](skills/sustainable-engineering/templates/MISSING.md)\n')
    assert.equal(check(inbound).code, 1)
    assert.match(check(inbound).err, /MISSING\.md -> missing/u)

    const onlyTemplates = sandbox(t)
    write(onlyTemplates, 'skills/sustainable-engineering/templates/AGENTS.md', '[placeholder](docs/missing.md)\n')
    const empty = check(onlyTemplates)
    assert.equal(empty.code, 2)
    assert.match(empty.err, /no Markdown files/u)
    assert.equal(check(onlyTemplates, '--allow-empty').code, 0)
  })

  it('handles CJK headings with GitHub slugs', (t) => {
    const dir = sandbox(t)
    write(dir, 'README.md', '# 项目\n\n## 为什么会崩掉？\n\n[跳转](#为什么会崩掉)\n')
    assert.equal(check(dir).code, 0)
  })

  it('negative control: zero scanned files is exit 2 unless --allow-empty', (t) => {
    const dir = sandbox(t)
    write(dir, 'notes.txt', 'not markdown\n')
    const empty = check(dir)
    assert.equal(empty.code, 2)
    assert.match(empty.err, /no Markdown files/u)
    assert.equal(check(dir, '--allow-empty').code, 0)
    docs(dir)
    assert.equal(check(dir, '--exclude', '**').code, 2, 'excluding everything is an empty scan too')
  })

  const cases = [
    ['ignores headings hidden in a multi-line HTML comment', '<!--\n## Ghost\n-->\n\n[x](#ghost)\n', 1, /no heading or anchor "#ghost"/u],
    ['ignores links inside HTML comments', '# T\n\n<!-- [x](missing.md) -->\n', 0],
    ['ignores 4-space indented code blocks', '# T\n\nText.\n\n    [x](missing.md)\n', 0],
    ['checks indented list continuations, which are not code', '# T\n\n- item\n\n    [x](missing.md)\n', 1, /missing\.md -> missing/u],
    ['resolves balanced parentheses in a destination', '# T\n\n[x](file(v1).md)\n', 0],
    ['negative control: reports the whole parenthesized destination', '# T\n\n[x](gone(v1).md)\n', 1, /gone\(v1\)\.md -> missing gone\(v1\)\.md/u],
    ['resolves a destination split across lines', '# T\n\n[x](\nfile(v1).md\n)\n', 0],
    ['negative control: checks a destination split across lines', '# T\n\n[x](\nmissing.md\n)\n', 1, /README\.md:3: missing\.md -> missing/u],
    ['resolves Setext headings', 'Title\n=====\n\nSub section\n-----------\n\n[a](#title) [b](#sub-section)\n', 0],
    ['negative control: a Setext anchor that does not exist', 'Title\n=====\n\n[a](#subtitle)\n', 1, /"#subtitle"/u],
    ['allocates duplicate slugs against every used id like github-slugger', '# Foo\n\n# Foo-1\n\n# Foo\n\n[a](#foo) [b](#foo-1) [c](#foo-2)\n', 0],
    ['negative control: a duplicate slug that was never allocated', '# Foo\n\n# Foo-1\n\n# Foo\n\n[d](#foo-3)\n', 1, /"#foo-3"/u],
    ['resolves root-relative links from --root', '# T\n\n[x](/file(v1).md)\n', 0],
    ['skips front matter', '---\ntitle: x\n---\n\n# T\n\n[x](#t)\n', 0],
    ['checks links nested in image links', '# T\n\n[![badge](missing.svg)](file(v1).md)\n', 1, /missing\.svg -> missing/u],
    ['keeps inline-code text in heading slugs', '# API `foo()`\n\n[valid](#api-foo)\n', 0],
    ['negative control: a slug that drops the inline-code text', '# API `foo()`\n\n[wrong](#api)\n', 1, /no heading or anchor "#api"/u],
    ['still ignores links inside inline code in headings', '# See `[x](missing.md)`\n', 0],
  ]
  for (const [name, readme, code, expected] of cases) {
    it(name, (t) => {
      const dir = sandbox(t)
      write(dir, 'file(v1).md', '# File\n')
      write(dir, 'README.md', readme)
      const result = check(dir)
      assert.equal(result.code, code, `${result.out}${result.err}`)
      if (expected) assert.match(result.err, expected)
    })
  }

  it('scans symlinks the same way with and without Git: never directly, only their targets', (t) => {
    if (process.platform === 'win32') return t.skip('symlinks need privileges on Windows')
    const dir = sandbox(t)
    write(dir, 'AGENTS.md', '# Rules\n\n[gone](missing.md)\n')
    symlinkSync('AGENTS.md', join(dir, 'CLAUDE.md'))
    const walked = check(dir)
    assert.equal(walked.code, 1)
    assert.equal(walked.err.match(/missing\.md -> missing/gu).length, 1)
    git(dir, 'init', '-q')
    commitAll(dir, 'seed')
    const listed = check(dir)
    assert.equal(listed.code, 1)
    assert.equal(listed.err.match(/missing\.md -> missing/gu).length, 1)
  })

  it('distinguishes a missing Git (directory walk) from a failing Git (exit 2)', (t) => {
    if (process.platform === 'win32') return t.skip('uses a POSIX shell stub')
    const dir = sandbox(t)
    docs(dir)
    const noGit = sandbox(t)
    const walked = run('verify-md-links.mjs', [], dir, { ...process.env, PATH: noGit })
    assert.equal(walked.code, 0, walked.err)
    const broken = sandbox(t)
    write(broken, 'git', '#!/bin/sh\necho "fatal: simulated failure" >&2\nexit 128\n')
    chmodSync(join(broken, 'git'), 0o755)
    const failed = run('verify-md-links.mjs', [], dir, { ...process.env, PATH: `${broken}${delimiter}${process.env.PATH}` })
    assert.equal(failed.code, 2)
    assert.match(failed.err, /git rev-parse failed/u)
  })

  it('negative control: rejects nested, unclosed, empty-alternative, and unmatched brace globs with exit 2', (t) => {
    const dir = sandbox(t)
    docs(dir)
    for (const bad of ['docs/{a,b.md', 'docs/{a,{b,c}}.md', 'docs/a}.md', 'docs/{a,}.md']) {
      const res = check(dir, '--exclude', bad)
      assert.equal(res.code, 2, `expected exit 2 for ${bad}`)
    }
  })

  it('handles Setext backticked headings while rejecting bare inline-code and fenced pseudo-headings', (t) => {
    const dir = sandbox(t)
    write(dir, 'doc.md', [
      '[See build](#build)',
      '',
      '`Build`',
      '-----',
      '',
      'Instructions.',
      '',
      '# API `foo()`',
      '',
      '# API `foo()`',
      '',
      '[first](#api-foo) [second](#api-foo-1)',
      '',
    ].join('\n'))
    const ok = check(dir)
    assert.equal(ok.code, 0, ok.err)

    write(dir, 'README.md', '# Real\n\n`## Fake Anchor`\n\n```md\n## Fenced Anchor\n```\n\n`<a id="code-anchor"></a>`\n\n[broken](#fake-anchor)\n[fenced](#fenced-anchor)\n[code](#code-anchor)\n')
    const bad = check(dir)
    assert.equal(bad.code, 1)
    assert.match(bad.err, /#fake-anchor/u)
    assert.match(bad.err, /#fenced-anchor/u)
    assert.match(bad.err, /#code-anchor/u)
  })
})
