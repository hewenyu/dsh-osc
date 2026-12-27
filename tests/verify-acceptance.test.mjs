import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, runAcceptance, sandbox, write } from './helpers.mjs'

describe('verify-acceptance (acceptance-gate)', () => {
  it('saves and checks worktree snapshots and rejects paths inside --root or symlink aliases with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    const snap = join(outside, 'snap.json')
    write(repo, 'src/app.js', 'export const ok = true\n')

    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', join(repo, 'snap.json')], repo).code, 2)
    const aliasDir = join(outside, 'repo-alias')
    symlinkSync(repo, aliasDir)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', join(aliasDir, 'snap.json')], repo).code, 2)
    const dangling = join(outside, 'dangling.json')
    symlinkSync(join(repo, 'pwn.json'), dangling)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', dangling], repo).code, 2)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--verify-clean', dangling], repo).code, 2)
    const minSpec = join(outside, 'min.json')
    write(outside, 'min.json', JSON.stringify({ criteria: [{ id: 'c', requirement: 'r', command: 'node -e "0"' }] }))
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', minSpec, '--out', dangling], repo).code, 2)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', minSpec, '--check-snapshot', join(repo, 'snap.json')], repo).code, 2)
    mkdirSync(join(outside, 'deep/sub'), { recursive: true })
    mkdirSync(join(outside, 'other'))
    symlinkSync(join(outside, 'other'), join(outside, 'deep/sub/dir-link'))
    symlinkSync(relative(join(outside, 'other'), join(repo, 'pwn.json')), join(outside, 'other/rel-dangling.json'))
    const relDangling = join(outside, 'deep/sub/dir-link/rel-dangling.json')
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', relDangling], repo).code, 2)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', minSpec, '--out', relDangling], repo).code, 2)
    const loop = join(outside, 'loop')
    symlinkSync(loop, loop)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', join(loop, 'sub/snap.json')], repo).code, 2)
    assert.equal(existsSync(join(repo, 'pwn.json')), false)

    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', snap], repo).code, 0)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--verify-clean', snap], repo).code, 0)

    write(repo, 'src/stray.tmp', 'junk\n')
    const drift = runAcceptance('verify-acceptance.mjs', ['--verify-clean', snap], repo)
    assert.equal(drift.code, 1)
    assert.match(drift.err, /added: src\/stray\.tmp/u)
  })

  it('verifies executed criteria, negative controls, coupled paths, regressionSuite, and manual_gate sign-off', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/cli.mjs', 'console.log("ok")\n')
    write(repo, 'docs/cli.md', '# CLI\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'base')

    write(repo, 'src/cli.mjs', 'console.log("updated")\n')
    write(repo, 'docs/cli.md', '# CLI updated\n')

    const snap = join(outside, 'pre.json')
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--snapshot', snap], repo).code, 0)

    const specPath = join(outside, 'acceptance.json')
    const outPath = join(outside, 'report.json')
    const baseSpec = {
      criteria: [
        {
          id: 'cli-output',
          requirement: 'CLI prints updated status and rejects missing flag',
          command: 'node src/cli.mjs',
          expectExit: 0,
          expectOutput: 'updated',
          notOutput: '/ERROR/i',
          negativeCommand: 'node -e "process.exit(1)"',
          coupled: ['docs/cli.md'],
        },
        {
          id: 'visual-check',
          requirement: 'Verify 375px layout in browser',
          kind: 'manual_gate',
          inspector: 'owner',
          pendingReason: 'Requires manual screenshot review',
        },
      ],
      coupled: [{ when: ['src/**/*.mjs'], require: ['docs/cli.md'], reason: 'CLI docs must follow CLI edits' }],
      regressionSuite: [{ id: 'round-1', round: 1, command: 'node -e "console.log(42)"', expectOutput: '42' }],
    }
    write(outside, 'acceptance.json', JSON.stringify(baseSpec))

    const passPending = runAcceptance('verify-acceptance.mjs', ['--spec', specPath, '--base', 'HEAD', '--check-snapshot', snap, '--require-negative-controls', '--out', outPath, '--json'], repo)
    assert.equal(passPending.code, 0, passPending.err)
    const parsed = JSON.parse(passPending.out)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.pendingManualGates.length, 1)

    const blockedSignoff = runAcceptance('verify-acceptance.mjs', ['--spec', specPath, '--base', 'HEAD', '--require-signoff'], repo)
    assert.equal(blockedSignoff.code, 1)
    assert.match(blockedSignoff.err, /unsigned_manual_gate/u)

    const signedSpec = {
      ...baseSpec,
      criteria: [
        baseSpec.criteria[0],
        { id: 'visual-check', requirement: 'Verify 375px layout in browser', kind: 'manual_gate', inspector: 'owner', signedOffBy: 'alice', evidence: 'screenshot-375px.png' },
      ],
    }
    write(outside, 'acceptance-signed.json', JSON.stringify(signedSpec))
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', join(outside, 'acceptance-signed.json'), '--base', 'HEAD', '--require-signoff'], repo).code, 0)
  })

  it('catches pipe-masked failures, tautological negativeCommand, missed coupled files, regression failures, and worktree mutations', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.mjs', 'export const a = 1\n')
    write(repo, 'docs/a.md', '# A\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'seed')
    write(repo, 'src/a.mjs', 'export const a = 2\n')

    if (process.platform !== 'win32') {
      const piped = join(outside, 'piped.json')
      write(outside, 'piped.json', JSON.stringify({
        criteria: [{ id: 'pipe', requirement: 'pipefail catches left-hand failure', command: 'false | cat' }],
      }))
      const pipeRes = runAcceptance('verify-acceptance.mjs', ['--spec', piped], repo)
      assert.equal(pipeRes.code, 1)
      assert.match(pipeRes.err, /expected exit 0, got 1/u)
    }

    const taut = join(outside, 'taut.json')
    write(outside, 'taut.json', JSON.stringify({
      criteria: [{ id: 'bad-neg', requirement: 'negative must fail', command: 'node -e "process.exit(0)"', negativeCommand: 'node -e "process.exit(0)"' }],
    }))
    const tautRes = runAcceptance('verify-acceptance.mjs', ['--spec', taut], repo)
    assert.equal(tautRes.code, 1)
    assert.match(tautRes.err, /tautological_guard/u)

    const noNeg = join(outside, 'no-neg.json')
    write(outside, 'no-neg.json', JSON.stringify({
      criteria: [{ id: 'missing-neg', requirement: 'requires negative', command: 'node -e "process.exit(0)"' }],
    }))
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', noNeg, '--require-negative-controls'], repo).code, 1)

    const coupled = join(outside, 'coupled.json')
    write(outside, 'coupled.json', JSON.stringify({
      criteria: [{ id: 'c1', requirement: 'ok', command: 'node -e "process.exit(0)"' }],
      coupled: [{ when: ['src/**/*.mjs'], require: ['docs/a.md'] }],
    }))
    const coupledFail = runAcceptance('verify-acceptance.mjs', ['--spec', coupled, '--base', 'HEAD'], repo)
    assert.equal(coupledFail.code, 1)
    assert.match(coupledFail.err, /missing_coupled_change/u)

    const reg = join(outside, 'reg.json')
    write(outside, 'reg.json', JSON.stringify({
      criteria: [{ id: 'c1', requirement: 'ok', command: 'node -e "process.exit(0)"' }],
      regressionSuite: [{ id: 'r1', round: 2, command: 'node -e "process.exit(1)"' }],
    }))
    const regFail = runAcceptance('verify-acceptance.mjs', ['--spec', reg], repo)
    assert.equal(regFail.code, 1)
    assert.match(regFail.err, /regression_failed/u)

    const mut = join(outside, 'mut.json')
    write(outside, 'mut.json', JSON.stringify({
      criteria: [{ id: 'm1', requirement: 'must not mutate', command: `node -e "import('node:fs').then(fs => fs.writeFileSync('dirty.tmp', 'x'))"` }],
    }))
    const mutFail = runAcceptance('verify-acceptance.mjs', ['--spec', mut], repo)
    assert.equal(mutFail.code, 1)
    assert.match(mutFail.err, /worktree mutated during execution/u)
  })

  it('enforces 100% session coverage, guardrail commands, and waivers in --retro mode', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.mjs', 'export const a = 1\n')

    const validRetro = join(outside, 'retro-ok.json')
    write(outside, 'retro-ok.json', JSON.stringify({
      scope: 'demo-repo',
      sessionsTotal: 10,
      sessionsReviewed: 10,
      blockers: [
        {
          id: 'b1',
          category: 'fake_green_unrun_verification',
          severity: 'P0',
          occurrences: 3,
          reworkRounds: 5,
          rootCause: 'guard lacked negative control',
          evidence: ['session:s1', 'PR #4'],
          guardCommand: 'node -e "process.exit(0)"',
          guardNegativeCommand: 'node -e "process.exit(1)"',
        },
        {
          id: 'b2',
          category: 'visual_ux_and_external_gate',
          severity: 'P1',
          occurrences: 2,
          reworkRounds: 1,
          rootCause: 'external notarization 403',
          evidence: ['session:s2'],
          waivedBy: 'owner',
          trackingRef: 'ISSUE-99',
        },
        {
          id: 'b3',
          category: 'over_engineering_and_trust_noise',
          severity: 'P2',
          occurrences: 1,
          reworkRounds: 0,
          rootCause: 'minor one-off',
          evidence: ['session:s3'],
        },
      ],
    }))
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--retro', validRetro], repo).code, 0)

    const partial = join(outside, 'retro-partial.json')
    write(outside, 'retro-partial.json', JSON.stringify({ scope: 'demo', sessionsTotal: 10, sessionsReviewed: 8, blockers: [] }))
    const partialRes = runAcceptance('verify-acceptance.mjs', ['--retro', partial], repo)
    assert.equal(partialRes.code, 1)
    assert.match(partialRes.err, /incomplete_session_coverage/u)

    const unclosed = join(outside, 'retro-unclosed.json')
    write(outside, 'retro-unclosed.json', JSON.stringify({
      scope: 'demo',
      sessionsTotal: 5,
      sessionsReviewed: 5,
      blockers: [{ id: 'u1', category: 'fix_induced_regression', severity: 'P1', occurrences: 2, reworkRounds: 4, rootCause: 'whack-a-mole', evidence: ['PR #7'] }],
    }))
    const unclosedRes = runAcceptance('verify-acceptance.mjs', ['--retro', unclosed], repo)
    assert.equal(unclosedRes.code, 1)
    assert.match(unclosedRes.err, /unclosed_blocker/u)

    const badGuard = join(outside, 'retro-bad-guard.json')
    write(outside, 'retro-bad-guard.json', JSON.stringify({
      scope: 'demo',
      sessionsTotal: 5,
      sessionsReviewed: 5,
      blockers: [{ id: 'g1', category: 'env_os_ci_asymmetry', severity: 'P0', occurrences: 1, reworkRounds: 1, rootCause: 'broken check', evidence: ['PR #8'], guardCommand: 'node -e "process.exit(0)"', guardNegativeCommand: 'node -e "process.exit(0)"' }],
    }))
    const badGuardRes = runAcceptance('verify-acceptance.mjs', ['--retro', badGuard], repo)
    assert.equal(badGuardRes.code, 1)
    assert.match(badGuardRes.err, /tautological_guard/u)
  })

  it('rejects malformed schemas, bad flags, and --out inside --root with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.mjs', 'export const a = 1\n')
    const validSpec = join(outside, 'spec.json')
    write(outside, 'spec.json', JSON.stringify({ criteria: [{ id: 'a', requirement: 'r', command: 'node -e "0"' }] }))

    assert.equal(runAcceptance('verify-acceptance.mjs', [], repo).code, 2)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', validSpec, '--out', join(repo, 'out.json')], repo).code, 2)
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--retro', validSpec, '--base', 'HEAD'], repo).code, 2)

    const badSchema = join(outside, 'bad.json')
    for (const payload of [
      { criteria: [] },
      { criteria: [{ id: 'x', requirement: 'r', kind: 'manual_gate', inspector: 'me' }] },
      { criteria: [{ id: 'x', requirement: 'r', kind: 'manual_gate', inspector: 'me', signedOffBy: 'alice', pendingReason: 'still pending' }] },
      { scope: 'x', sessionsTotal: 1, sessionsReviewed: 2, blockers: [] },
      { scope: 'x', sessionsTotal: 1, sessionsReviewed: 1, blockers: [{ id: 'b', category: 'over_engineering_and_trust_noise', severity: 'P2', occurrences: 1, rootCause: 'r', evidence: ['e'], waivedBy: 'owner' }] },
      { scope: 'x', sessionsTotal: 1, sessionsReviewed: 1, blockers: [{ id: 'b', category: 'unknown_cat', severity: 'P0', occurrences: 1, rootCause: 'r', evidence: ['e'] }] },
    ]) {
      write(outside, 'bad.json', JSON.stringify(payload))
      const flag = 'scope' in payload ? '--retro' : '--spec'
      assert.equal(runAcceptance('verify-acceptance.mjs', [flag, badSchema], repo).code, 2)
    }
  })

  it('closes adversarial regressions: long-output matching, rename/delete/subdir coupled rules, non-git symlinks, dirty fail-fast, and manual_gate reporting', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'packages/sub/src/a.mjs', 'export const a = 1\n')
    write(repo, 'packages/sub/docs/a.md', '# A\n')
    git(repo, 'init', '-q')
    commitAll(repo, 'seed')

    const longOut = join(outside, 'long.json')
    write(outside, 'long.json', JSON.stringify({
      criteria: [{ id: 'long-ok', requirement: 'match beyond 4000 chars', command: `node -e "console.log('x'.repeat(5000) + 'READY')"`, expectOutput: 'READY' }],
      regressionSuite: [{ id: 'long-bad', command: `node -e "console.log('x'.repeat(5000) + 'FORBIDDEN')"`, notOutput: 'FORBIDDEN' }],
    }))
    const longRes = runAcceptance('verify-acceptance.mjs', ['--spec', longOut], repo)
    assert.equal(longRes.code, 1)
    assert.match(longRes.err, /1\/1 executed criterion\/criteria and 0\/1 regression/u)
    assert.match(longRes.err, /FORBIDDEN/u)

    const nonGit = sandbox(t)
    write(nonGit, 'a.txt', 'hello\n')
    const symSpec = join(outside, 'sym.json')
    write(outside, 'sym.json', JSON.stringify({
      criteria: [{ id: 'sym', requirement: 'must catch stray symlink', command: `node -e "import('node:fs').then(fs => fs.symlinkSync('a.txt', 'link.txt'))"` }],
    }))
    const symRes = runAcceptance('verify-acceptance.mjs', ['--spec', symSpec], nonGit)
    assert.equal(symRes.code, 1)
    assert.match(symRes.err, /added: link\.txt/u)

    const marker = join(outside, 'should-not-exist')
    write(repo, 'packages/sub/src/dirty.txt', 'dirty\n')
    const dirtySpec = join(outside, 'dirty.json')
    write(outside, 'dirty.json', JSON.stringify({
      criteria: [{ id: 'no-run', requirement: 'fail fast on dirty repo', command: `node -e "require('node:fs').writeFileSync(process.argv[1], 'ran')" ${JSON.stringify(marker)}` }],
    }))
    const dirtyRes = runAcceptance('verify-acceptance.mjs', ['--spec', dirtySpec, '--require-clean'], repo)
    assert.equal(dirtyRes.code, 1)
    assert.match(dirtyRes.err, /dirty_pre_state|not clean before execution/u)
    assert.equal(existsSync(marker), false)

    git(repo, 'clean', '-fd', '-q')
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', dirtySpec, '--require-clean'], repo).code, 0)
    assert.equal(existsSync(marker), true)
    git(repo, 'mv', 'packages/sub/src/a.mjs', 'packages/sub/src/moved.mjs')
    const renameSpec = join(outside, 'rename.json')
    write(outside, 'rename.json', JSON.stringify({
      criteria: [{ id: 'ok', requirement: 'ok', command: 'node -e "0"' }],
      coupled: [{ when: ['src/a.mjs'], require: ['docs/a.md'] }],
    }))
    const renameFail = runAcceptance('verify-acceptance.mjs', ['--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub'))
    assert.equal(renameFail.code, 1)
    assert.match(renameFail.err, /missing_coupled_change/u)

    write(repo, 'packages/sub/docs/a.md', '# A updated\n')
    assert.equal(runAcceptance('verify-acceptance.mjs', ['--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub')).code, 0)

    git(repo, 'rm', '-f', '-q', 'packages/sub/docs/a.md')
    const deleteFail = runAcceptance('verify-acceptance.mjs', ['--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub'))
    assert.equal(deleteFail.code, 1)
    assert.match(deleteFail.err, /missing_coupled_change/u)

    const manualSpec = join(outside, 'manual.json')
    write(outside, 'manual.json', JSON.stringify({
      criteria: [
        { id: 'fail-exec', requirement: 'fails', command: 'node -e "process.exit(1)"' },
        { id: 'pending-ui', requirement: 'ui', kind: 'manual_gate', inspector: 'alice', pendingReason: 'needs screenshot' },
      ],
      coupled: [{ when: ['src/**'], require: ['docs/a.md'] }],
    }))
    const manualRes = runAcceptance('verify-acceptance.mjs', ['--spec', manualSpec], repo)
    assert.equal(manualRes.code, 1)
    assert.match(manualRes.err, /0\/1 executed criterion\/criteria.*manual gates: 0 signed, 1 pending/u)
    assert.match(manualRes.err, /verify-acceptance pending \[pending-ui\] \(inspector=alice\): needs screenshot/u)
    assert.match(manualRes.err, /--base was omitted/u)
  })
})
