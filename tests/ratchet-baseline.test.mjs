import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, fingerprint, git, read, run, sandbox, TEMPLATES, write } from './helpers.mjs'

describe('ratchet-baseline', () => {
  const CONFIG_PATH = 'scripts/governance/ratchet.config.json'
  const BASELINE = 'scripts/governance/ratchet.baseline.json'
  const CONFIG = {
    baseline: BASELINE,
    exclude: ['vendor/**'],
    rules: [{ id: 'no-any-cast', pattern: '\\bas\\s+any\\b', include: ['src/**/*.ts'], exclude: ['**/*.d.ts'], message: 'no as any' }],
  }
  const config = (dir, value) => write(dir, CONFIG_PATH, JSON.stringify(value, null, 2))
  const baseline = dir => JSON.parse(read(dir, BASELINE))
  const setup = (t, value = CONFIG) => {
    const dir = sandbox(t)
    config(dir, value)
    write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\nconst z = w as any\n')
    write(dir, 'src/types.d.ts', 'declare const q: any; const r = q as any\n')
    write(dir, 'vendor/lib.ts', 'const v = u as any\n')
    return dir
  }
  const adopted = (t, value = CONFIG) => {
    const dir = setup(t, value)
    assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
    git(dir, 'init', '-q')
    commitAll(dir, 'adopt the ratchet')
    return dir
  }

  it('--init freezes legacy findings and the check then passes', (t) => {
    const dir = setup(t)
    const init = run('ratchet-baseline.mjs', ['--init'], dir)
    assert.equal(init.code, 0, init.err)
    assert.match(init.out, /recorded 2 existing finding/u)
    assert.deepEqual(Object.keys(baseline(dir)['no-any-cast']), ['src/a.ts'])
    const check = run('ratchet-baseline.mjs', [], dir)
    assert.equal(check.code, 0, check.err)
  })

  it('keeps an allowance when a legacy line is re-indented or moved within its file', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/a.ts', 'const ok = 1\nconst z =   w as any\n\n    const x = y as any\n')
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  it('negative control: a new finding fails, even in a file that already has allowances', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\nconst z = w as any\nconst n = m as any\n')
    const result = run('ratchet-baseline.mjs', [], dir)
    assert.equal(result.code, 1)
    assert.match(result.err, /src\/a\.ts:4\s+\[no-any-cast\]/u)
  })

  it('negative control: duplicating an allowed line is a new finding (counts are exact)', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/a.ts', 'const x = y as any\nconst x = y as any\nconst z = w as any\n')
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 1)
  })

  it('a fixed finding blocks the check until --prune ratchets the baseline down', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\nconst z = w as unknown as number\n')
    const stale = run('ratchet-baseline.mjs', [], dir)
    assert.equal(stale.code, 1)
    assert.match(stale.err, /no longer exist.*--prune/su)
    const prune = run('ratchet-baseline.mjs', ['--prune'], dir)
    assert.equal(prune.code, 0, prune.err)
    assert.match(prune.out, /1 recorded finding\(s\) remain/u)
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  it('negative control: --prune refuses while a new finding exists and leaves the baseline untouched', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    const before = read(dir, BASELINE)
    write(dir, 'src/b.ts', 'const k = j as any\n')
    const prune = run('ratchet-baseline.mjs', ['--prune'], dir)
    assert.equal(prune.code, 1)
    assert.match(prune.err, /--prune refused/u)
    assert.equal(read(dir, BASELINE), before)
  })

  it('negative control: there is no way to re-init over an existing baseline', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/b.ts', 'const k = j as any\n')
    const reinit = run('ratchet-baseline.mjs', ['--init'], dir)
    assert.equal(reinit.code, 2)
    assert.match(reinit.err, /No command adds allowances/u)
    const reinitRule = run('ratchet-baseline.mjs', ['--init-rule', 'no-any-cast'], dir)
    assert.equal(reinitRule.code, 2)
  })

  it('--init-rule records a newly adopted rule once', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    write(dir, 'src/c.ts', '// TODO fix me\n')
    const value = structuredClone(CONFIG)
    value.rules.push({ id: 'no-bare-todo', pattern: 'TODO(?!\\()', include: ['src/**'] })
    config(dir, value)
    const before = run('ratchet-baseline.mjs', [], dir)
    assert.equal(before.code, 1)
    assert.match(before.err, /--init-rule no-bare-todo/u)
    assert.equal(run('ratchet-baseline.mjs', ['--init-rule', 'no-bare-todo'], dir).code, 0)
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  it('negative control: a configured rule with zero findings still must be recorded', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    const value = structuredClone(CONFIG)
    value.rules.push({ id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] })
    config(dir, value)
    const check = run('ratchet-baseline.mjs', [], dir)
    assert.equal(check.code, 1)
    assert.match(check.err, /no-eval is configured but not recorded/u)
    assert.equal(run('ratchet-baseline.mjs', ['--init-rule', 'no-eval'], dir).code, 0)
    assert.deepEqual(baseline(dir)['no-eval'], {})
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  it('negative control: a recorded rule cannot be dropped from the config; retiring it keeps a tombstone', (t) => {
    const dir = setup(t)
    run('ratchet-baseline.mjs', ['--init'], dir)
    config(dir, { ...CONFIG, rules: [{ id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] }] })
    run('ratchet-baseline.mjs', ['--init-rule', 'no-eval'], dir)
    const dropped = run('ratchet-baseline.mjs', [], dir)
    assert.equal(dropped.code, 1)
    assert.match(dropped.err, /no-any-cast is recorded but no longer configured/u)
    const prune = run('ratchet-baseline.mjs', ['--prune'], dir)
    assert.equal(prune.code, 1)
    assert.ok(baseline(dir)['no-any-cast'], '--prune must not erase a recorded rule')
    config(dir, { ...CONFIG, rules: [{ id: 'no-any-cast', retired: 'superseded by typescript-eslint no-explicit-any' }, { id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] }] })
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 1, 'the retired rule still has entries to prune')
    assert.equal(run('ratchet-baseline.mjs', ['--prune'], dir).code, 0)
    assert.deepEqual(baseline(dir)['no-any-cast'], {})
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  it('uses git-visible files inside a work tree, so ignored files are not scanned', (t) => {
    const dir = setup(t)
    git(dir, 'init', '-q')
    write(dir, '.gitignore', 'src/generated/\n')
    write(dir, 'src/generated/out.ts', 'const g = h as any\n')
    const init = run('ratchet-baseline.mjs', ['--init'], dir)
    assert.match(init.out, /recorded 2 existing finding/u)
  })

  it('rejects malformed config, unknown fields, and a corrupted baseline with exit 2', (t) => {
    const dir = setup(t)
    config(dir, { ...CONFIG, rules: [{ id: 'x', pattern: '(', include: ['**'] }] })
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 2)
    config(dir, { ...CONFIG, rules: [{ ...CONFIG.rules[0], allowempty: true }] })
    const typo = run('ratchet-baseline.mjs', [], dir)
    assert.equal(typo.code, 2)
    assert.match(typo.err, /unknown field "allowempty"/u)
    config(dir, CONFIG)
    write(dir, BASELINE, JSON.stringify({ 'no-any-cast': { 'src/a.ts': { nothex: 1 } } }))
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 2)
  })

  it('accepts the shipped config template, whose rules pass their own self-tests', (t) => {
    const dir = sandbox(t)
    write(dir, CONFIG_PATH, readFileSync(join(TEMPLATES, 'ratchet.config.json'), 'utf8'))
    write(dir, 'src/app.ts', 'export const a = 1\n')
    const init = run('ratchet-baseline.mjs', ['--init'], dir)
    assert.equal(init.code, 0, init.err)
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
  })

  describe('empty scans', () => {
    it('negative control: a rule whose include matches no file is a configuration error', (t) => {
      const dir = setup(t, { ...CONFIG, rules: [{ ...CONFIG.rules[0], include: ['srcs/**/*.ts'] }] })
      for (const args of [['--init'], []]) {
        const result = run('ratchet-baseline.mjs', args, dir)
        assert.equal(result.code, 2)
        assert.match(result.err, /no-any-cast scanned zero files/u)
      }
      const list = run('ratchet-baseline.mjs', ['--list'], dir)
      assert.equal(list.code, 0)
      assert.match(list.out, /no-any-cast: 0 finding\(s\) in 0 scanned file\(s\), EMPTY SCOPE/u)
    })

    it('an optional rule with "allowEmpty": true may scan nothing', (t) => {
      const dir = setup(t, { ...CONFIG, rules: [...CONFIG.rules, { id: 'no-unwrap', pattern: '\\.unwrap\\(\\)', include: ['**/*.rs'], allowEmpty: true }] })
      assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
      assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
      assert.match(run('ratchet-baseline.mjs', ['--list'], dir).out, /no-any-cast: 2 finding\(s\) in 1 scanned file\(s\)/u)
    })
  })

  describe('multiline rules', () => {
    const PY = {
      baseline: BASELINE,
      rules: [{ id: 'no-python-silent-except', multiline: true, pattern: '^[ \\t]*except\\b[^:\\n]*:(?:\\s*#[^\\n]*)*\\s*pass\\b', include: ['**/*.py'] }],
    }
    const legacy = 'try:\n    run()\nexcept Exception:\n    pass\n\ntry:\n    stop()\nexcept OSError:  # best effort\n    pass\n'

    it('freezes multi-line `except Exception:` / `pass` handlers', (t) => {
      const dir = sandbox(t)
      config(dir, PY)
      write(dir, 'app/jobs.py', legacy)
      const init = run('ratchet-baseline.mjs', ['--init'], dir)
      assert.equal(init.code, 0, init.err)
      assert.match(init.out, /recorded 2 existing finding/u)
      write(dir, 'app/jobs.py', `\n\n${legacy}`)
      assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0, 'moving the block keeps its allowance')
    })

    it('negative control: a new multi-line silent handler fails', (t) => {
      const dir = sandbox(t)
      config(dir, PY)
      write(dir, 'app/jobs.py', legacy)
      run('ratchet-baseline.mjs', ['--init'], dir)
      write(dir, 'app/jobs.py', `${legacy}\ntry:\n    flush()\nexcept ValueError:\n    pass\n`)
      const result = run('ratchet-baseline.mjs', [], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /app\/jobs\.py:13\s+\[no-python-silent-except\]/u)
    })
  })

  describe('self-test samples', () => {
    it('passes when mustMatch matches and mustNotMatch does not', (t) => {
      const dir = setup(t, { ...CONFIG, rules: [{ ...CONFIG.rules[0], mustMatch: ['x as any'], mustNotMatch: ['x as unknown', 'company'] }] })
      assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
    })

    it('negative control: a pattern that misses its mustMatch sample is exit 2', (t) => {
      const dir = setup(t, { ...CONFIG, rules: [{ ...CONFIG.rules[0], pattern: '\\bas\\s+anything\\b', mustMatch: ['x as any'] }] })
      const result = run('ratchet-baseline.mjs', ['--list'], dir)
      assert.equal(result.code, 2)
      assert.match(result.err, /no-any-cast fails its self-test: mustMatch sample "x as any" does not match/u)
    })

    it('negative control: a pattern that matches its mustNotMatch sample is exit 2', (t) => {
      const dir = setup(t, { ...CONFIG, rules: [{ ...CONFIG.rules[0], pattern: 'any', mustNotMatch: ['company'] }] })
      const result = run('ratchet-baseline.mjs', [], dir)
      assert.equal(result.code, 2)
      assert.match(result.err, /mustNotMatch sample "company" matches/u)
    })
  })

  describe('--findings from an external linter', () => {
    const EXT = { baseline: BASELINE, rules: [{ id: 'ruff-s110', external: true, message: 'try-except-pass' }] }
    const setupExternal = (t) => {
      const dir = sandbox(t)
      config(dir, EXT)
      write(dir, 'app/jobs.py', 'try:\n    run()\nexcept Exception:\n    pass\n')
      write(dir, 'findings.json', JSON.stringify([{ rule: 'ruff-s110', file: 'app/jobs.py', line: 3 }]))
      return dir
    }

    it('ratchets linter findings under the same baseline contract, reading text from "line"', (t) => {
      const dir = setupExternal(t)
      const init = run('ratchet-baseline.mjs', ['--init', '--findings', 'findings.json'], dir)
      assert.equal(init.code, 0, init.err)
      assert.match(init.out, /recorded 1 existing finding/u)
      write(dir, 'app/jobs.py', '\n\ntry:\n    run()\nexcept Exception:\n    pass\n')
      write(dir, 'findings.json', JSON.stringify([{ rule: 'ruff-s110', file: join(dir, 'app/jobs.py'), line: 5 }]))
      const moved = run('ratchet-baseline.mjs', ['--findings', 'findings.json'], dir)
      assert.equal(moved.code, 0, moved.err)
    })

    it('negative control: a new external finding fails', (t) => {
      const dir = setupExternal(t)
      run('ratchet-baseline.mjs', ['--init', '--findings', 'findings.json'], dir)
      write(dir, 'findings.json', JSON.stringify([
        { rule: 'ruff-s110', file: 'app/jobs.py', line: 3 },
        { rule: 'ruff-s110', file: 'app/other.py', text: 'except BaseException:' },
      ]))
      const result = run('ratchet-baseline.mjs', ['--findings', 'findings.json'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /app\/other\.py:0\s+\[ruff-s110\]/u)
    })

    it('negative control: missing --findings, unknown rules, and escaping paths are exit 2', (t) => {
      const dir = setupExternal(t)
      run('ratchet-baseline.mjs', ['--init', '--findings', 'findings.json'], dir)
      assert.match(run('ratchet-baseline.mjs', [], dir).err, /external; pass --findings/u)
      write(dir, 'findings.json', JSON.stringify([{ rule: 'eslint-x', file: 'a.ts', text: 'x' }]))
      assert.equal(run('ratchet-baseline.mjs', ['--findings', 'findings.json'], dir).code, 2)
      write(dir, 'findings.json', JSON.stringify([{ rule: 'ruff-s110', file: '../outside.py', text: 'x' }]))
      assert.equal(run('ratchet-baseline.mjs', ['--findings', 'findings.json'], dir).code, 2)
      write(dir, 'findings.json', JSON.stringify({ rule: 'ruff-s110' }))
      assert.equal(run('ratchet-baseline.mjs', ['--findings', 'findings.json'], dir).code, 2)
    })
  })

  describe('--base monotonicity guard', () => {
    it('passes when the change only shrinks the baseline', (t) => {
      const dir = adopted(t)
      write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\n')
      assert.equal(run('ratchet-baseline.mjs', ['--prune'], dir).code, 0)
      const check = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(check.code, 0, check.err)
      assert.match(check.out, /nothing loosened since HEAD/u)
    })

    it('negative control: a hand-edited count fails', (t) => {
      const dir = adopted(t)
      write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\nconst z = w as any\nconst z = w as any\n')
      const value = baseline(dir)
      value['no-any-cast']['src/a.ts'][fingerprint('no-any-cast', 'const z = w as any')] = 2
      write(dir, BASELINE, JSON.stringify(value))
      assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0, 'without --base the edited baseline looks consistent')
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /rose from 1 to 2/u)
    })

    it('negative control: deleting the baseline and re-running --init with new debt fails', (t) => {
      const dir = adopted(t)
      write(dir, 'src/b.ts', 'const k = j as any\n')
      unlinkSync(join(dir, BASELINE))
      assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /new fingerprint/u)
    })

    it('negative control: dropping a rule, pruning, and re-adopting it with new debt fails', (t) => {
      const dir = adopted(t)
      const clean = { id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] }
      config(dir, { ...CONFIG, rules: [clean] })
      write(dir, BASELINE, JSON.stringify({ 'no-eval': {} }))
      write(dir, 'src/b.ts', 'const k = j as any\n')
      config(dir, { ...CONFIG, rules: [clean, CONFIG.rules[0]] })
      assert.equal(run('ratchet-baseline.mjs', ['--init-rule', 'no-any-cast'], dir).code, 0)
      assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0, 'without --base the laundering looks clean')
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /new fingerprint/u)
    })

    it('negative control: removing a recorded rule from config and baseline fails', (t) => {
      const dir = adopted(t, { ...CONFIG, rules: [...CONFIG.rules, { id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] }] })
      config(dir, { ...CONFIG, rules: [{ id: 'no-eval', pattern: '\\beval\\(', include: ['src/**/*.ts'] }] })
      write(dir, BASELINE, JSON.stringify({ 'no-eval': {} }))
      assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /no-any-cast was removed from the config/u)
    })

    it('negative control: narrowing include, widening exclude, or changing the pattern fails', (t) => {
      const loosen = [
        [{ ...CONFIG, rules: [{ ...CONFIG.rules[0], include: ['src/core/**/*.ts', 'src/*.ts'] }] }, /include lost "src\/\*\*\/\*\.ts"/u],
        [{ ...CONFIG, rules: [{ ...CONFIG.rules[0], exclude: ['**/*.d.ts', 'src/a.ts'] }] }, /exclude gained "src\/a\.ts"/u],
        [{ ...CONFIG, exclude: ['vendor/**', 'src/a.ts'] }, /config\.exclude gained "src\/a\.ts"/u],
        [{ ...CONFIG, rules: [{ ...CONFIG.rules[0], pattern: '\\bas\\s+any\\b(?!.*legacy)' }] }, /"pattern" changed/u],
      ]
      for (const [value, expected] of loosen) {
        const dir = adopted(t)
        write(dir, 'src/ok.ts', 'export const ok = 1\n')
        config(dir, value)
        const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
        assert.equal(result.code, 1, `${JSON.stringify(value)}\n${result.err}`)
        assert.match(result.err, expected)
      }
    })

    it('retiring a recorded rule with a reason passes', (t) => {
      const dir = adopted(t)
      config(dir, { ...CONFIG, rules: [{ id: 'no-any-cast', retired: 'typescript-eslint no-explicit-any owns this now' }] })
      assert.equal(run('ratchet-baseline.mjs', ['--prune'], dir).code, 0)
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 0, result.err)
    })

    it('rejects option-shaped refs, --base outside check and prune, and non-repositories with exit 2', (t) => {
      const dir = adopted(t)
      assert.equal(run('ratchet-baseline.mjs', ['--base', '--cached'], dir).code, 2)
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD', '--init'], dir).code, 2)
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'no-such-ref'], dir).code, 2)
      const plain = setup(t)
      run('ratchet-baseline.mjs', ['--init'], plain)
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], plain)
      assert.equal(result.code, 2)
      assert.match(result.err, /needs a Git work tree/u)
    })
  })

  describe('--base without a base ratchet or with a relocated config', () => {
    it('reports a first-adoption check instead of claiming nothing loosened', (t) => {
      const dir = setup(t)
      git(dir, 'init', '-q')
      commitAll(dir, 'before the ratchet')
      assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
      const result = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(result.code, 0, result.err)
      assert.match(result.out, /no base ratchet at HEAD; first-adoption check/u)
      assert.doesNotMatch(result.out, /nothing loosened/u)
    })

    it('a relocated config with an unchanged baseline passes', (t) => {
      const dir = adopted(t)
      git(dir, 'mv', CONFIG_PATH, 'scripts/governance/moved.config.json')
      const result = run('ratchet-baseline.mjs', ['--config', 'scripts/governance/moved.config.json', '--base', 'HEAD'], dir)
      assert.equal(result.code, 0, result.err)
      assert.match(result.out, /nothing loosened since HEAD/u)
    })

    it('negative control: relocating the config cannot launder a re-initialized baseline', (t) => {
      const dir = adopted(t)
      git(dir, 'mv', CONFIG_PATH, 'scripts/governance/moved.config.json')
      write(dir, 'src/b.ts', 'const k = j as any\n')
      unlinkSync(join(dir, BASELINE))
      assert.equal(run('ratchet-baseline.mjs', ['--config', 'scripts/governance/moved.config.json', '--init'], dir).code, 0)
      const result = run('ratchet-baseline.mjs', ['--config', 'scripts/governance/moved.config.json', '--base', 'HEAD'], dir)
      assert.equal(result.code, 1)
      assert.match(result.err, /new fingerprint/u)
    })
  })

  describe('file moves', () => {
    it('git mv keeps every allowance once --prune --base carries it to the new path', (t) => {
      const dir = adopted(t)
      mkdirSync(join(dir, 'src/lib'))
      git(dir, 'mv', 'src/a.ts', 'src/lib/a.ts')
      const check = run('ratchet-baseline.mjs', [], dir)
      assert.equal(check.code, 1)
      assert.match(check.err, /run --prune --base <ref>/u)
      const prune = run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD'], dir)
      assert.equal(prune.code, 0, prune.err)
      assert.match(prune.out, /moved 2 allowance\(s\)/u)
      assert.deepEqual(Object.keys(baseline(dir)['no-any-cast']), ['src/lib/a.ts'])
      const guarded = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(guarded.code, 0, guarded.err)
    })

    it('extracting legacy lines into a new file carries their allowances', (t) => {
      const dir = adopted(t)
      write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\n')
      write(dir, 'src/extracted.ts', 'const z = w as any\n')
      const prune = run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD'], dir)
      assert.equal(prune.code, 0, prune.err)
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir).code, 0)
    })

    it('negative control: git mv plus one extra violation still fails and leaves the baseline untouched', (t) => {
      const dir = adopted(t)
      mkdirSync(join(dir, 'src/lib'))
      git(dir, 'mv', 'src/a.ts', 'src/lib/a.ts')
      write(dir, 'src/lib/a.ts', `${read(dir, 'src/lib/a.ts')}const n = m as any\n`)
      const before = read(dir, BASELINE)
      const prune = run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD'], dir)
      assert.equal(prune.code, 1)
      assert.match(prune.err, /src\/lib\/a\.ts:4\s+\[no-any-cast\]/u)
      assert.equal(read(dir, BASELINE), before)
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir).code, 1)
    })

    it('negative control: an allowance never moves into an existing file', (t) => {
      const dir = adopted(t)
      write(dir, 'src/existing.ts', 'export const e = 1\n')
      commitAll(dir, 'add an existing file')
      write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\n')
      write(dir, 'src/existing.ts', 'export const e = 1\nconst z = w as any\n')
      assert.equal(run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD'], dir).code, 1)
    })

    it('--prune --base --carry-existing moves spare allowances into an existing modified file without growing totals', (t) => {
      const dir = adopted(t)
      write(dir, 'src/existing.ts', 'export const e = 1\n')
      commitAll(dir, 'add an existing file')
      write(dir, 'src/a.ts', 'const x = y as any\nconst ok = 1\n')
      write(dir, 'src/existing.ts', 'export const e = 1\nconst z = w as any\n')
      assert.equal(run('ratchet-baseline.mjs', ['--carry-existing'], dir).code, 2)
      assert.equal(run('ratchet-baseline.mjs', ['--prune', '--carry-existing'], dir).code, 2)
      const carried = run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD', '--carry-existing'], dir)
      assert.equal(carried.code, 0, carried.err)
      assert.match(carried.out, /moved 1 allowance\(s\)/u)
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir).code, 0)

      write(dir, 'src/existing.ts', 'export const e = 1\nconst z = w as any\nconst z = w as any\n')
      assert.equal(run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD', '--carry-existing'], dir).code, 1)
    })
  })

  describe('match fingerprinting, --sarif, --allow-loosening, and glob hardening', () => {
    it('keeps allowance across surrounding line edits when fingerprint is "match" and guards fingerprint changes under --base', (t) => {
      const cfg = {
        baseline: BASELINE,
        rules: [{ id: 'no-any-match', pattern: '\\bas\\s+any\\b', fingerprint: 'match', include: ['src/**/*.ts'] }],
      }
      const dir = adopted(t, cfg)
      write(dir, 'src/a.ts', 'const renamedX = y as any\nconst ok = 1\nconst renamedZ = w as any\n')
      const ok = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(ok.code, 0, ok.err)

      config(dir, { ...cfg, rules: [{ ...cfg.rules[0], fingerprint: 'line' }] })
      const changed = run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir)
      assert.equal(changed.code, 1)
      assert.match(changed.err, /"fingerprint" changed/u)
    })

    it('ingests SARIF v2.1.0 with sourceRule mapping, ignores unconfigured rules, and rejects malformed or escaping SARIF', (t) => {
      const cfg = {
        baseline: BASELINE,
        rules: [{ id: 'ruff-s110', external: true, sourceRule: 'S110', message: 'try-except-pass' }],
      }
      const dir = sandbox(t)
      config(dir, cfg)
      write(dir, 'app/jobs.py', 'try:\n    run()\nexcept Exception:\n    pass\n')
      const makeSarif = results => JSON.stringify({ version: '2.1.0', runs: [{ results }] })
      write(dir, 'report.sarif', makeSarif([
        { ruleId: 'UNCONFIGURED', locations: [{ physicalLocation: { artifactLocation: { uri: 'app/jobs.py' }, region: { startLine: 1 } } }] },
        { ruleId: 'S110', locations: [{ physicalLocation: { artifactLocation: { uri: 'app/jobs.py' }, region: { startLine: 3 } } }] },
      ]))
      const init = run('ratchet-baseline.mjs', ['--init', '--sarif', 'report.sarif'], dir)
      assert.equal(init.code, 0, init.err)
      assert.match(init.out, /recorded 1 existing finding/u)
      assert.equal(run('ratchet-baseline.mjs', ['--sarif', 'report.sarif'], dir).code, 0)

      write(dir, 'report.sarif', makeSarif([
        { ruleId: 'S110', locations: [{ physicalLocation: { artifactLocation: { uri: 'app/jobs.py' }, region: { startLine: 3 } } }] },
        { ruleId: 'S110', locations: [{ physicalLocation: { artifactLocation: { uri: 'app/other.py' }, region: { snippet: { text: 'except BaseException:' } } } }] },
      ]))
      assert.equal(run('ratchet-baseline.mjs', ['--sarif', 'report.sarif'], dir).code, 1)

      write(dir, 'report.sarif', makeSarif([
        { ruleId: 'S110', locations: [{ physicalLocation: { artifactLocation: { uri: '../outside.py' }, region: { snippet: { text: 'x' } } } }] },
      ]))
      assert.equal(run('ratchet-baseline.mjs', ['--sarif', 'report.sarif'], dir).code, 2)
      write(dir, 'report.sarif', JSON.stringify({ version: '2.1.0' }))
      assert.equal(run('ratchet-baseline.mjs', ['--sarif', 'report.sarif'], dir).code, 2)
    })

    it('--allow-loosening waives policy loosening only in check --base and never waives new findings', (t) => {
      const dir = adopted(t)
      assert.equal(run('ratchet-baseline.mjs', ['--allow-loosening'], dir).code, 2)
      assert.equal(run('ratchet-baseline.mjs', ['--prune', '--base', 'HEAD', '--allow-loosening'], dir).code, 2)

      config(dir, { ...CONFIG, exclude: ['vendor/**', 'src/ignored.ts'] })
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD'], dir).code, 1)
      const waived = run('ratchet-baseline.mjs', ['--base', 'HEAD', '--allow-loosening'], dir)
      assert.equal(waived.code, 0, waived.err)
      assert.match(waived.out, /loosening allowed by --allow-loosening/u)

      write(dir, 'src/new.ts', 'const k = j as any\n')
      assert.equal(run('ratchet-baseline.mjs', ['--base', 'HEAD', '--allow-loosening'], dir).code, 1)
    })

    it('negative control: rejects nested, unclosed, empty-alternative, and unmatched brace globs with exit 2', (t) => {
      for (const bad of ['src/{a,b.ts', 'src/{a,{b,c}}.ts', 'src/a}.ts', 'src/{a,}.ts']) {
        const dir = setup(t, { ...CONFIG, rules: [{ ...CONFIG.rules[0], include: [bad] }] })
        assert.equal(run('ratchet-baseline.mjs', [], dir).code, 2, `expected exit 2 for ${bad}`)
      }
    })
  })
})
