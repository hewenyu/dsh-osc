import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, run, sandbox, write } from './helpers.mjs'

describe('verify-review-proof', () => {
  it('verifies real citations, safetyFact, reproduced and verified findings in isolated TMPDIR, and confirms clean worktree', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/calc.mjs', 'export const add = (a, b) => a + b\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'seed')

    const snap = join(outside, 'pre.json')
    const claimsFile = join(outside, 'claims.json')
    const outFile = join(outside, 'verified.json')
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', snap], repo).code, 0)

    write(outside, 'claims.json', JSON.stringify({
      intent: 'add returns the sum of two numbers',
      safetyFact: {
        claim: 'add(2, 3) returns 5',
        proofStep: 4,
        command: `node -e "import('./src/calc.mjs').then(m => console.log('sum', m.add(2, 3)))"`,
        expectOutput: 'sum 5',
      },
      findings: [
        {
          title: 'string concatenation bug',
          grade: 'reproduced',
          file: 'src/calc.mjs',
          line: 1,
          command: `node -e "import('./src/calc.mjs').then(m => { if (m.add('1', 2) === '12') { console.log('concat'); process.exit(1) } })"`,
          expectExit: 1,
          expectOutput: 'concat',
        },
        {
          title: 'uses external TMPDIR',
          grade: 'verified',
          file: 'src/calc.mjs',
          line: 1,
          command: `node -e "import('node:fs').then(fs => {fs.writeFileSync(process.env.TMPDIR + '/probe.txt', 'ok'); console.log(fs.readFileSync(process.env.TMPDIR + '/probe.txt', 'utf8'))})"`,
          expectOutput: 'ok',
          expectExit: 0,
        },
        {
          title: 'untested prod timeout',
          grade: 'static lead',
          file: 'src/calc.mjs',
          line: 1,
          blockedBy: 'requires live upstream latency',
        },
      ],
    }))

    const ok = run('verify-review-proof.mjs', ['--verify', claimsFile, '--check-snapshot', snap, '--require-clean', '--out', outFile, '--json'], repo)
    assert.equal(ok.code, 0, ok.err || ok.out)
    const report = JSON.parse(ok.out)
    assert.equal(report.ok, true)
    assert.equal(report.verified.length, 2)
    assert.equal(report.staticLeads.length, 1)
    assert.equal(report.dropped.length, 0)
    assert.equal(report.snapshotDrift.clean, true)
  })

  it('fails on refuted claims (unless --drop-refuted), invalid file:line, failed safetyFact, or dirtied worktree', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.js', 'export const a = 1\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'seed')

    const refuted = join(outside, 'refuted.json')
    write(outside, 'refuted.json', JSON.stringify({
      findings: [{ title: 'ghost bug', grade: 'reproduced', file: 'src/a.js', line: 1, command: 'node -e "process.exit(0)"', expectExit: 1, expectOutput: 'ghost' }],
    }))
    assert.equal(run('verify-review-proof.mjs', ['--verify', refuted], repo).code, 1)
    const dropped = run('verify-review-proof.mjs', ['--verify', refuted, '--drop-refuted', '--json'], repo)
    assert.equal(dropped.code, 0, dropped.err || dropped.out)
    assert.equal(JSON.parse(dropped.out).dropped.length, 1)

    const badLine = join(outside, 'badline.json')
    write(outside, 'badline.json', JSON.stringify({
      findings: [{ title: 'bad line', grade: 'verified', file: 'src/a.js', line: 99, command: 'node --version', expectOutput: 'v' }],
    }))
    assert.equal(run('verify-review-proof.mjs', ['--verify', badLine], repo).code, 1)

    const badSafety = join(outside, 'badsafety.json')
    write(outside, 'badsafety.json', JSON.stringify({
      safetyFact: { claim: 'broken invariant', proofStep: 4, command: 'node -e "process.exit(1)"', expectOutput: 'passed' },
    }))
    assert.equal(run('verify-review-proof.mjs', ['--verify', badSafety], repo).code, 1)

    const mutating = join(outside, 'mutating.json')
    write(outside, 'mutating.json', JSON.stringify({
      findings: [{ title: 'leaves junk', grade: 'verified', file: 'src/a.js', line: 1, command: `node -e "import('node:fs').then(fs => fs.writeFileSync('dirty.tmp', 'x'))"`, expectOutput: 'written' }],
    }))
    const dirtied = run('verify-review-proof.mjs', ['--verify', mutating], repo)
    assert.equal(dirtied.code, 1)
    assert.match(dirtied.err, /worktree mutated during verification/u)
  })

  it('rejects setup failures and masked pipes as review evidence', t => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'cli.mjs', `if (process.argv[2] !== 'ok') { console.error('invalid config'); process.exit(2) } console.log('valid')`)
    const claim = { title: 'invalid input', grade: 'reproduced', file: 'cli.mjs', line: 1, command: 'node cli.mjs bad', expectExit: 2, expectOutput: 'invalid config' }
    const verify = findings => run('verify-review-proof.mjs', ['--verify', write(outside, 'proof.json', JSON.stringify({ findings })), '--drop-refuted', '--json'], repo)
    for (const change of [{ expectExit: undefined }, { expectExit: 0 }, { expectExit: 127 }, { expectExit: 'nonzero' }, { expectOutput: undefined }, { expectOutput: ' ' }, { expectOutput: '/.*/' }]) {
      assert.equal(verify([{ ...claim, ...change }]).code, 2, JSON.stringify(change))
    }
    const result = verify([claim, { ...claim, command: './missing-test-tool' }, { ...claim, command: 'node missing.mjs', expectExit: 1 },
      { ...claim, command: 'node cli.mjs bad | node cli.mjs ok', grade: 'verified', expectExit: 0, expectOutput: 'valid' }])
    assert.equal(result.code, 0, result.err)
    const report = JSON.parse(result.out)
    assert.deepEqual(report.verified.map(item => item.command), [claim.command])
    assert.equal(report.dropped.length, 3)
  })

  it('rejects invalid schemas and snapshot/out paths inside --root with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.js', 'export const a = 1\n')
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', join(repo, 'snap.json')], repo).code, 2)
    const aliasDir = join(outside, 'repo-alias')
    symlinkSync(repo, aliasDir)
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', join(aliasDir, 'snap.json')], repo).code, 2)
    const dangling = join(outside, 'dangling.json')
    symlinkSync(join(repo, 'pwn.json'), dangling)
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', dangling], repo).code, 2)
    const claims = join(outside, 'claims.json')
    write(outside, 'claims.json', JSON.stringify({ findings: [] }))
    assert.equal(run('verify-review-proof.mjs', ['--verify', claims, '--out', dangling], repo).code, 2)
    mkdirSync(join(outside, 'deep/sub'), { recursive: true })
    mkdirSync(join(outside, 'other'))
    symlinkSync(join(outside, 'other'), join(outside, 'deep/sub/dir-link'))
    symlinkSync(relative(join(outside, 'other'), join(repo, 'pwn.json')), join(outside, 'other/rel-dangling.json'))
    const relDangling = join(outside, 'deep/sub/dir-link/rel-dangling.json')
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', relDangling], repo).code, 2)
    assert.equal(run('verify-review-proof.mjs', ['--verify', claims, '--out', relDangling], repo).code, 2)
    const loop = join(outside, 'loop')
    symlinkSync(loop, loop)
    assert.equal(run('verify-review-proof.mjs', ['--snapshot', join(loop, 'sub/snap.json')], repo).code, 2)
    assert.equal(existsSync(join(repo, 'pwn.json')), false)

    const badCases = [
      { safetyFact: { claim: 'x', proofStep: 4 } },
      { findings: [{ title: 'x', grade: 'static lead', file: 'src/a.js', line: 1, command: 'echo hi', blockedBy: 'env' }] },
      { findings: [{ title: 'x', grade: 'static lead', file: 'src/a.js', line: 1 }] },
      { findings: [{ title: 'x', grade: 'reproduced', file: 'src/a.js', line: 1 }] },
      { findings: [{ title: 'x', grade: 'bogus', file: 'src/a.js', line: 1, command: 'echo hi' }] },
      { findings: [{ title: 'x', grade: 'verified', file: '../out.js', line: 1, command: 'echo hi' }] },
    ]
    for (const [idx, payload] of badCases.entries()) {
      const p = join(outside, `bad-${idx}.json`)
      write(outside, `bad-${idx}.json`, JSON.stringify(payload))
      assert.equal(run('verify-review-proof.mjs', ['--verify', p], repo).code, 2, `expected exit 2 for case ${idx}`)
    }
  })
})
