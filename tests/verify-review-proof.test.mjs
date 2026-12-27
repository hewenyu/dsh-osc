import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, runReview, sandbox, write } from './helpers.mjs'

describe('verify-review-proof (adversarial-review)', () => {
  it('verifies real citations, safetyFact, reproduced and verified findings in isolated TMPDIR, and confirms clean worktree', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/calc.mjs', 'export const add = (a, b) => a + b\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'seed')

    const snap = join(outside, 'pre.json')
    const claimsFile = join(outside, 'claims.json')
    const outFile = join(outside, 'verified.json')
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', snap], repo).code, 0)

    write(outside, 'claims.json', JSON.stringify({
      intent: 'add returns the sum of two numbers',
      safetyFact: {
        claim: 'add(2, 3) returns 5',
        proofStep: 4,
        command: `node -e "import('./src/calc.mjs').then(m => { if (m.add(2, 3) !== 5) process.exit(1) })"`,
      },
      findings: [
        {
          title: 'string concatenation bug',
          grade: 'reproduced',
          file: 'src/calc.mjs',
          line: 1,
          command: `node -e "import('./src/calc.mjs').then(m => { if (m.add('1', 2) === '12') { console.log('concat'); process.exit(1) } })"`,
          expectOutput: 'concat',
        },
        {
          title: 'uses external TMPDIR',
          grade: 'verified',
          file: 'src/calc.mjs',
          line: 1,
          command: `node -e "import('node:fs').then(fs => fs.writeFileSync(process.env.TMPDIR + '/probe.txt', 'ok'))"`,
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

    const ok = runReview('verify-review-proof.mjs', ['--verify', claimsFile, '--check-snapshot', snap, '--require-clean', '--out', outFile, '--json'], repo)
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
      findings: [{ title: 'ghost bug', grade: 'reproduced', file: 'src/a.js', line: 1, command: 'node -e "process.exit(0)"' }],
    }))
    assert.equal(runReview('verify-review-proof.mjs', ['--verify', refuted], repo).code, 1)
    const dropped = runReview('verify-review-proof.mjs', ['--verify', refuted, '--drop-refuted', '--json'], repo)
    assert.equal(dropped.code, 0, dropped.err || dropped.out)
    assert.equal(JSON.parse(dropped.out).dropped.length, 1)

    const badLine = join(outside, 'badline.json')
    write(outside, 'badline.json', JSON.stringify({
      findings: [{ title: 'bad line', grade: 'verified', file: 'src/a.js', line: 99, command: 'node -e "process.exit(0)"' }],
    }))
    assert.equal(runReview('verify-review-proof.mjs', ['--verify', badLine], repo).code, 1)

    const badSafety = join(outside, 'badsafety.json')
    write(outside, 'badsafety.json', JSON.stringify({
      safetyFact: { claim: 'broken invariant', proofStep: 4, command: 'node -e "process.exit(1)"' },
    }))
    assert.equal(runReview('verify-review-proof.mjs', ['--verify', badSafety], repo).code, 1)

    const mutating = join(outside, 'mutating.json')
    write(outside, 'mutating.json', JSON.stringify({
      findings: [{ title: 'leaves junk', grade: 'verified', file: 'src/a.js', line: 1, command: `node -e "import('node:fs').then(fs => fs.writeFileSync('dirty.tmp', 'x'))"` }],
    }))
    const dirtied = runReview('verify-review-proof.mjs', ['--verify', mutating], repo)
    assert.equal(dirtied.code, 1)
    assert.match(dirtied.err, /worktree mutated during verification/u)
  })

  it('rejects invalid schemas and snapshot/out paths inside --root with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.js', 'export const a = 1\n')
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', join(repo, 'snap.json')], repo).code, 2)
    const aliasDir = join(outside, 'repo-alias')
    symlinkSync(repo, aliasDir)
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', join(aliasDir, 'snap.json')], repo).code, 2)
    const dangling = join(outside, 'dangling.json')
    symlinkSync(join(repo, 'pwn.json'), dangling)
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', dangling], repo).code, 2)
    const claims = join(outside, 'claims.json')
    write(outside, 'claims.json', JSON.stringify({ findings: [] }))
    assert.equal(runReview('verify-review-proof.mjs', ['--verify', claims, '--out', dangling], repo).code, 2)
    mkdirSync(join(outside, 'deep/sub'), { recursive: true })
    mkdirSync(join(outside, 'other'))
    symlinkSync(join(outside, 'other'), join(outside, 'deep/sub/dir-link'))
    symlinkSync(relative(join(outside, 'other'), join(repo, 'pwn.json')), join(outside, 'other/rel-dangling.json'))
    const relDangling = join(outside, 'deep/sub/dir-link/rel-dangling.json')
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', relDangling], repo).code, 2)
    assert.equal(runReview('verify-review-proof.mjs', ['--verify', claims, '--out', relDangling], repo).code, 2)
    const loop = join(outside, 'loop')
    symlinkSync(loop, loop)
    assert.equal(runReview('verify-review-proof.mjs', ['--snapshot', join(loop, 'sub/snap.json')], repo).code, 2)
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
      assert.equal(runReview('verify-review-proof.mjs', ['--verify', p], repo).code, 2, `expected exit 2 for case ${idx}`)
    }
  })
})
