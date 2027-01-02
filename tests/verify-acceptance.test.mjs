import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, REPO, run, sandbox, write } from './helpers.mjs'

const ids = n => Array.from({ length: n }, (_, i) => 's' + (i + 1))
const inventoryFor = n => ({
  scope: 'demo',
  sources: [{ id: 'journal', status: 'complete', sessions: ids(n).map(id => ({ id, canonicalId: id })) }],
})
const reviewFor = n => ({
  scope: 'demo', sessionsTotal: n, sessionsReviewed: n,
  reviewed: ids(n).map(id => ({ id, evidence: 'local:' + id })), blockers: [],
})
const guardForFile = {
  guardCommand: 'cat src/a.mjs', guardExpectOutput: 'export const a = 1',
  guardNegativeCommand: 'grep -F "missing export" src/a.mjs || { echo "export not found"; exit 3; }',
  guardNegativeExpectExit: 3, guardNegativeExpectOutput: 'export not found',
}

describe('verify-acceptance', () => {
  it('saves and checks worktree snapshots and rejects paths inside --root or symlink aliases with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    const snap = join(outside, 'snap.json')
    write(repo, 'src/app.js', 'export const ok = true\n')

    assert.equal(run('verify-acceptance.mjs', ['--snapshot', join(repo, 'snap.json')], repo).code, 2)
    const aliasDir = join(outside, 'repo-alias')
    symlinkSync(repo, aliasDir)
    assert.equal(run('verify-acceptance.mjs', ['--snapshot', join(aliasDir, 'snap.json')], repo).code, 2)
    const dangling = join(outside, 'dangling.json')
    symlinkSync(join(repo, 'pwn.json'), dangling)
    assert.equal(run('verify-acceptance.mjs', ['--snapshot', dangling], repo).code, 2)
    assert.equal(run('verify-acceptance.mjs', ['--verify-clean', dangling], repo).code, 2)
    const minSpec = join(outside, 'min.json')
    write(outside, 'min.json', JSON.stringify({ criteria: [{ id: 'c', requirement: 'r', command: 'node -e "0"' }] }))
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', minSpec, '--out', dangling], repo).code, 2)
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', minSpec, '--check-snapshot', join(repo, 'snap.json')], repo).code, 2)
    mkdirSync(join(outside, 'deep/sub'), { recursive: true })
    mkdirSync(join(outside, 'other'))
    symlinkSync(join(outside, 'other'), join(outside, 'deep/sub/dir-link'))
    symlinkSync(relative(join(outside, 'other'), join(repo, 'pwn.json')), join(outside, 'other/rel-dangling.json'))
    const relDangling = join(outside, 'deep/sub/dir-link/rel-dangling.json')
    assert.equal(run('verify-acceptance.mjs', ['--snapshot', relDangling], repo).code, 2)
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', minSpec, '--out', relDangling], repo).code, 2)
    const loop = join(outside, 'loop')
    symlinkSync(loop, loop)
    assert.equal(run('verify-acceptance.mjs', ['--snapshot', join(loop, 'sub/snap.json')], repo).code, 2)
    assert.equal(existsSync(join(repo, 'pwn.json')), false)

    assert.equal(run('verify-acceptance.mjs', ['--snapshot', snap], repo).code, 0)
    assert.equal(run('verify-acceptance.mjs', ['--verify-clean', snap], repo).code, 0)

    write(repo, 'src/stray.tmp', 'junk\n')
    const drift = run('verify-acceptance.mjs', ['--verify-clean', snap], repo)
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

    write(repo, 'src/cli.mjs', 'if (!process.argv[2]) { console.error("missing flag"); process.exit(2) } console.log("updated")\n')
    write(repo, 'docs/cli.md', '# CLI updated\n')

    const snap = join(outside, 'pre.json')
    assert.equal(run('verify-acceptance.mjs', ['--snapshot', snap], repo).code, 0)

    const specPath = join(outside, 'acceptance.json')
    const outPath = join(outside, 'report.json')
    const baseSpec = {
      criteria: [
        {
          id: 'cli-output',
          requirement: 'CLI prints updated status and rejects missing flag',
          command: 'node src/cli.mjs --flag',
          expectExit: 0,
          expectOutput: 'updated',
          notOutput: '/ERROR/i',
          negativeCommand: 'node src/cli.mjs',
          negativeExpectExit: 2,
          negativeExpectOutput: 'missing flag',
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
      coupled: [{ when: ['src/**/*.mjs'], require: ['docs/cli.md'], reason: 'CLI docs must follow CLI edits', command: 'cat docs/cli.md', expectOutput: 'CLI updated' }],
      regressionSuite: [{ id: 'round-1', round: 1, command: 'node -e "console.log(42)"', expectOutput: '42' }],
    }
    write(outside, 'acceptance.json', JSON.stringify(baseSpec))

    const passPending = run('verify-acceptance.mjs', ['--preview', '--spec', specPath, '--base', 'HEAD', '--check-snapshot', snap, '--require-negative-controls', '--out', outPath, '--json'], repo)
    assert.equal(passPending.code, 0, passPending.err)
    const parsed = JSON.parse(passPending.out)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.pendingManualGates.length, 1)

    const blockedSignoff = run('verify-acceptance.mjs', ['--preview', '--spec', specPath, '--base', 'HEAD', '--require-signoff'], repo)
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
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', join(outside, 'acceptance-signed.json'), '--base', 'HEAD', '--require-signoff'], repo).code, 0)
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
      const pipeRes = run('verify-acceptance.mjs', ['--preview', '--spec', piped], repo)
      assert.equal(pipeRes.code, 1)
      assert.match(pipeRes.err, /expected exit 0, got 1/u)
    }

    const taut = join(outside, 'taut.json')
    write(outside, 'taut.json', JSON.stringify({
      criteria: [{ id: 'bad-neg', requirement: 'negative must fail', command: 'node -e "process.exit(0)"', negativeCommand: 'node -e "process.exit(0)"' }],
    }))
    const tautRes = run('verify-acceptance.mjs', ['--preview', '--spec', taut], repo)
    assert.equal(tautRes.code, 1)
    assert.match(tautRes.err, /tautological_guard/u)

    const noNeg = join(outside, 'no-neg.json')
    write(outside, 'no-neg.json', JSON.stringify({
      criteria: [{ id: 'missing-neg', requirement: 'requires negative', command: 'node -e "process.exit(0)"' }],
    }))
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', noNeg, '--require-negative-controls'], repo).code, 1)

    const coupled = join(outside, 'coupled.json')
    write(outside, 'coupled.json', JSON.stringify({
      criteria: [{ id: 'c1', requirement: 'ok', command: 'node -e "process.exit(0)"' }],
      coupled: [{ when: ['src/**/*.mjs'], require: ['docs/a.md'] }],
    }))
    const coupledFail = run('verify-acceptance.mjs', ['--preview', '--spec', coupled, '--base', 'HEAD'], repo)
    assert.equal(coupledFail.code, 1)
    assert.match(coupledFail.err, /missing_coupled_change/u)

    const reg = join(outside, 'reg.json')
    write(outside, 'reg.json', JSON.stringify({
      criteria: [{ id: 'c1', requirement: 'ok', command: 'node -e "process.exit(0)"' }],
      regressionSuite: [{ id: 'r1', round: 2, command: 'node -e "process.exit(1)"' }],
    }))
    const regFail = run('verify-acceptance.mjs', ['--preview', '--spec', reg], repo)
    assert.equal(regFail.code, 1)
    assert.match(regFail.err, /regression_failed/u)

    const mut = join(outside, 'mut.json')
    write(outside, 'mut.json', JSON.stringify({
      criteria: [{ id: 'm1', requirement: 'must not mutate', command: `node -e "import('node:fs').then(fs => fs.writeFileSync('dirty.tmp', 'x'))"` }],
    }))
    const mutFail = run('verify-acceptance.mjs', ['--preview', '--spec', mut], repo)
    assert.equal(mutFail.code, 1)
    assert.match(mutFail.err, /worktree mutated during execution/u)
  })

  it('enforces 100% session coverage, guardrail commands, and waivers in --retro mode', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.mjs', 'export const a = 1\n')

    const inventory = write(outside, 'inventory.json', JSON.stringify(inventoryFor(10)))
    const validRetro = join(outside, 'retro-ok.json')
    write(outside, 'retro-ok.json', JSON.stringify({
      ...reviewFor(10),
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
          ...guardForFile,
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
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--inventory', inventory, '--retro', validRetro], repo).code, 0)

    const partial = join(outside, 'retro-partial.json')
    write(outside, 'retro-partial.json', JSON.stringify({ ...reviewFor(8), sessionsTotal: 10, sessionsReviewed: 8, blockers: [] }))
    const partialRes = run('verify-acceptance.mjs', ['--preview', '--inventory', inventory, '--retro', partial], repo)
    assert.equal(partialRes.code, 1)
    assert.match(partialRes.err, /incomplete_session_coverage/u)

    write(outside, 'inventory.json', JSON.stringify(inventoryFor(5)))
    const unclosed = join(outside, 'retro-unclosed.json')
    write(outside, 'retro-unclosed.json', JSON.stringify({
      ...reviewFor(5),
      sessionsTotal: 5,
      sessionsReviewed: 5,
      blockers: [{ id: 'u1', category: 'fix_induced_regression', severity: 'P1', occurrences: 2, reworkRounds: 4, rootCause: 'whack-a-mole', evidence: ['PR #7'] }],
    }))
    const unclosedRes = run('verify-acceptance.mjs', ['--preview', '--inventory', inventory, '--retro', unclosed], repo)
    assert.equal(unclosedRes.code, 1)
    assert.match(unclosedRes.err, /unclosed_blocker/u)

    const badGuard = join(outside, 'retro-bad-guard.json')
    write(outside, 'retro-bad-guard.json', JSON.stringify({
      ...reviewFor(5),
      sessionsTotal: 5,
      sessionsReviewed: 5,
      blockers: [{ id: 'g1', category: 'env_os_ci_asymmetry', severity: 'P0', occurrences: 1, reworkRounds: 1, rootCause: 'broken check', evidence: ['PR #8'], ...guardForFile, guardNegativeCommand: guardForFile.guardCommand }],
    }))
    const badGuardRes = run('verify-acceptance.mjs', ['--preview', '--inventory', inventory, '--retro', badGuard], repo)
    assert.equal(badGuardRes.code, 1)
    assert.match(badGuardRes.err, /tautological_guard/u)
  })

  it('rejects malformed schemas, bad flags, and --out inside --root with exit 2', (t) => {
    const repo = sandbox(t)
    const outside = sandbox(t)
    write(repo, 'src/a.mjs', 'export const a = 1\n')
    const validSpec = join(outside, 'spec.json')
    write(outside, 'spec.json', JSON.stringify({ criteria: [{ id: 'a', requirement: 'r', command: 'node -e "0"' }] }))

    assert.equal(run('verify-acceptance.mjs', [], repo).code, 2)
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', validSpec, '--out', join(repo, 'out.json')], repo).code, 2)
    assert.equal(run('verify-acceptance.mjs', ['--retro', validSpec, '--base', 'HEAD'], repo).code, 2)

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
      const extra = flag === '--retro' ? ['--inventory', validSpec] : []
      assert.equal(run('verify-acceptance.mjs', [flag, badSchema, ...extra], repo).code, 2)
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
    const longRes = run('verify-acceptance.mjs', ['--preview', '--spec', longOut], repo)
    assert.equal(longRes.code, 1)
    assert.match(longRes.err, /1\/1 executed criterion\/criteria and 0\/1 regression/u)
    assert.match(longRes.err, /FORBIDDEN/u)

    const nonGit = sandbox(t)
    write(nonGit, 'a.txt', 'hello\n')
    const symSpec = join(outside, 'sym.json')
    write(outside, 'sym.json', JSON.stringify({
      criteria: [{ id: 'sym', requirement: 'must catch stray symlink', command: `node -e "import('node:fs').then(fs => fs.symlinkSync('a.txt', 'link.txt'))"` }],
    }))
    const symRes = run('verify-acceptance.mjs', ['--preview', '--spec', symSpec], nonGit)
    assert.equal(symRes.code, 1)
    assert.match(symRes.err, /added: link\.txt/u)

    const marker = join(outside, 'should-not-exist')
    write(repo, 'packages/sub/src/dirty.txt', 'dirty\n')
    const dirtySpec = join(outside, 'dirty.json')
    write(outside, 'dirty.json', JSON.stringify({
      criteria: [{ id: 'no-run', requirement: 'fail fast on dirty repo', command: `node -e "require('node:fs').writeFileSync(process.argv[1], 'ran')" ${JSON.stringify(marker)}` }],
    }))
    const dirtyRes = run('verify-acceptance.mjs', ['--preview', '--spec', dirtySpec, '--require-clean'], repo)
    assert.equal(dirtyRes.code, 1)
    assert.match(dirtyRes.err, /dirty_pre_state|not clean before execution/u)
    assert.equal(existsSync(marker), false)

    git(repo, 'clean', '-fd', '-q')
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', dirtySpec, '--require-clean'], repo).code, 0)
    assert.equal(existsSync(marker), true)
    git(repo, 'mv', 'packages/sub/src/a.mjs', 'packages/sub/src/moved.mjs')
    const renameSpec = join(outside, 'rename.json')
    write(outside, 'rename.json', JSON.stringify({
      criteria: [{ id: 'ok', requirement: 'ok', command: 'node -e "0"' }],
      coupled: [{ when: ['src/a.mjs'], require: ['docs/a.md'], command: 'cat docs/a.md', expectOutput: 'A updated' }],
    }))
    const renameFail = run('verify-acceptance.mjs', ['--preview', '--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub'))
    assert.equal(renameFail.code, 1)
    assert.match(renameFail.err, /missing_coupled_change/u)

    write(repo, 'packages/sub/docs/a.md', '# A updated\n')
    assert.equal(run('verify-acceptance.mjs', ['--preview', '--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub')).code, 0)

    git(repo, 'rm', '-f', '-q', 'packages/sub/docs/a.md')
    const deleteFail = run('verify-acceptance.mjs', ['--preview', '--spec', renameSpec, '--base', 'HEAD'], join(repo, 'packages/sub'))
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
    const manualRes = run('verify-acceptance.mjs', ['--preview', '--spec', manualSpec], repo)
    assert.equal(manualRes.code, 1)
    assert.match(manualRes.err, /0\/1 executed criterion\/criteria.*manual gates: 0 signed, 1 pending/u)
    assert.match(manualRes.err, /verify-acceptance pending \[pending-ui\] \(inspector=alice\): needs screenshot/u)
    assert.match(manualRes.err, /--base was omitted/u)
  })
})

const ledger = '.github/acceptance.json'
const invoke = (dir, ...args) => run('verify-acceptance.mjs', [...args, '--json'], dir)
function expectReport(dir, code, ...args) {
  const result = invoke(dir, ...args)
  assert.equal(result.code, code, result.err || result.out)
  return JSON.parse(result.out)
}
function setup(t) {
  const repo = sandbox(t)
  const outside = sandbox(t)
  git(repo, 'init', '-q')
  write(repo, 'src/a.mjs', 'export const a = 1\n')
  write(repo, 'cli.mjs', [
    "if (process.argv[2] !== 'ok') { console.error('invalid config'); process.exit(2) }",
    "console.log('valid config')",
  ].join('\n'))
  commitAll(repo, 'initial')
  const base = git(repo, 'rev-parse', 'HEAD').trim()
  const criterion = {
    id: 'config', requirement: 'Read valid config and reject invalid config',
    command: 'node cli.mjs ok', expectOutput: 'valid config',
    negativeCommand: 'node cli.mjs invalid', negativeExpectExit: 2, negativeExpectOutput: 'invalid config',
  }
  const regression = { id: 'compat', round: 1, command: 'cat src/a.mjs', expectOutput: 'export const a = 1' }
  const spec = { criteria: [criterion], regressionSuite: [regression] }
  const blocker = {
    id: 'missing-export', severity: 'P0', occurrences: 1, category: 'fix_induced_regression',
    rootCause: 'Export was removed', evidence: ['session:s1'],
  }
  const json = (name, data) => write(outside, name + '.json', JSON.stringify(data))
  const inventory = json('inventory', inventoryFor(2))
  const review = item => ['--retro', json('retro', { ...reviewFor(2), blockers: [item] }), '--inventory', inventory]
  return { repo, outside, base, spec, criterion, regression, blocker, json, inventory, review }
}

describe('durable acceptance', () => {
  it('follows committed tool moves without accepting altered diagnostics or dropped triggers', t => {
    const { repo, criterion } = setup(t)
    const original = 'old/cli.mjs'
    const destination = 'current/cli.mjs'
    write(repo, original, readFileSync(join(repo, 'cli.mjs')))
    unlinkSync(join(repo, 'cli.mjs'))
    const ledger = (file, trigger) => ({
      version: 1, regressionSuite: [], blockers: [],
      criteria: [{ ...criterion, command: `node ${file} ok`, negativeCommand: `node ${file} bad` }],
      coupled: [{ when: [trigger], require: ['README.md'], command: 'cat README.md', expectOutput: 'new path' }],
    })
    const save = data => write(repo, '.github/acceptance.json', JSON.stringify(data))
    save(ledger(original, 'old/*.mjs'))
    commitAll(repo, 'adopt tool')
    const release = ['--project', '--base', git(repo, 'rev-parse', 'HEAD').trim()]
    write(repo, 'README.md', 'new path')
    git(repo, 'mv', 'old', 'current')
    const updated = ledger(destination, destination)
    save(updated)
    commitAll(repo, 'relocate tool')
    assert.equal(expectReport(repo, 0, ...release).ready, true)
    for (const edit of [data => { data.criteria[0].negativeExpectOutput = 'config' }, data => { data.coupled = [] }]) {
      const changed = structuredClone(updated)
      edit(changed)
      save(changed)
      assert.equal(expectReport(repo, 1, ...release).failures[0].reason, 'frozen_rule_changed')
    }
  })

  it('rejects missing tools, modules, empty proofs and unrelated failures even in preview', t => {
    const { repo, criterion, json, review, blocker } = setup(t)
    for (const [negativeCommand, reason] of [
      ['./absent-runner', 'negative_execution_failed'],
      ['node absent.mjs', 'wrong_negative_failure'],
      ['node -e "process.exit(1)"', 'wrong_negative_failure'],
      ['node cli.mjs ok', 'tautological_guard'],
      ['echo unrelated >&2; exit 2', 'wrong_negative_failure'],
      ['echo invalid config >&2; exit 3', 'wrong_negative_failure'],
    ]) {
      const file = json('input', { criteria: [{ ...criterion, negativeCommand }] })
      const result = expectReport(repo, 1, '--preview', '--spec', file, '--require-negative-controls')
      assert.equal(result.failures[0].reason, reason, JSON.stringify(result.criteria[0].negative))
      const b = { ...blocker, ...guardForFile, guardNegativeCommand: negativeCommand, guardNegativeExpectExit: 2, guardNegativeExpectOutput: 'invalid config' }
      const guard = expectReport(repo, 1, '--preview', ...review(b))
      assert.equal(guard.failures[0].reason, reason)
      assert.equal(guard.blockers[0].guarded, false)
    }
    const file = json('proof', { criteria: [{ ...criterion, negativeExpectOutput: undefined }] })
    assert.equal(expectReport(repo, 1, '--preview', '--spec', file).failures[0].reason, 'missing_negative_proof')
    const collapsed = json('missing', { criteria: [{
      ...criterion, negativeCommand: './absent-runner || exit 1', negativeExpectExit: 1, negativeExpectOutput: 'absent-runner',
    }] })
    const missing = expectReport(repo, 1, '--preview', '--spec', collapsed)
    assert.equal(missing.criteria[0].negative.exitCode, 1)
    assert.equal(missing.failures[0].reason, 'negative_execution_failed')
    const good = expectReport(repo, 0, '--preview', '--spec', json('good', { criteria: [criterion] }))
    assert.equal(good.ready, false)
    assert.equal(good.criteria[0].negative.exitCode, 2)
  })

  it('reconciles native aliases, duplicates, unknown IDs, unread sources and counts', t => {
    const { repo, json, inventory } = setup(t)
    const data = reviewFor(2)
    const audit = raw => ['--retro', json('review', raw), '--inventory', inventory]
    const sources = inventoryFor(2).sources
    sources.push({ id: 'native', status: 'complete', sessions: [{ id: 'alias', canonicalId: 's1' }] })
    json('inventory', { scope: 'demo', sources })
    assert.deepEqual(expectReport(repo, 0, ...audit(data)).coverage, { sourceCount: 2, expected: 2, reviewed: 2, matched: true })
    for (const reviewed of [[data.reviewed[0], data.reviewed[0]], [data.reviewed[0], { id: 's3', evidence: 'orphan' }], []]) {
      const bad = expectReport(repo, 1, ...audit({ ...data, reviewed }))
      assert.ok(bad.failures.some(f => f.detail === 'missing session: s2'))
    }
    assert.equal(invoke(repo, ...audit({ ...data, reviewed: undefined })).code, 2)
    assert.equal(invoke(repo, '--retro', json('claims', data)).code, 2)
    sources[1].status = 'unreadable'
    json('inventory', { scope: 'demo', sources })
    assert.equal(expectReport(repo, 1, '--record', ...audit(data)).coverage.matched, false)
    assert.equal(existsSync(join(repo, ledger)), false)
  })

  it('keeps requirements and regressions through a fresh clone without prior session files', t => {
    const { repo, base, spec, json, criterion } = setup(t)
    const file = json('round-1', spec)
    assert.equal(expectReport(repo, 1, '--spec', file).failures[0].reason, 'unregistered_rule')
    const added = expectReport(repo, 0, '--record', '--spec', file)
    assert.equal(added.ready, false)
    commitAll(repo, 'register checks')
    unlinkSync(file)
    const next = sandbox(t)
    git(next, 'clone', '-q', repo, '.')
    const release = ['--project', '--base', base]
    assert.equal(expectReport(next, 0, ...release).ready, true)
    write(next, 'src/a.mjs', 'export const a = 2\n')
    commitAll(next, 'break compat')
    const partial = json('round-2', { criteria: [criterion] })
    assert.equal(expectReport(next, 1, '--spec', partial).failures[0].reason, 'regression_failed')
    assert.equal(expectReport(next, 1, ...release).failures[0].reason, 'regression_failed')
    const original = JSON.parse(readFileSync(join(next, ledger)))
    for (const edit of [p => p.criteria.pop(), p => p.regressionSuite.pop(), p => { p.regressionSuite[0].expectOutput = 'a = 2' }]) {
      const modified = structuredClone(original)
      edit(modified)
      write(next, ledger, JSON.stringify(modified))
      assert.equal(expectReport(next, 1, ...release).failures[0].reason, 'frozen_rule_changed')
    }
    commitAll(next, 'weaken a check after adding it on this branch')
    assert.equal(expectReport(next, 1, ...release).failures[0].reason, 'frozen_rule_changed')
    unlinkSync(join(next, ledger))
    commitAll(next, 'remove the whole ledger')
    assert.equal(expectReport(next, 1, ...release).ready, false)
  })

  it('keeps the project ledger comment-deletion rule and its diagnostic negative control registered', () => {
    const ledger = JSON.parse(readFileSync(join(REPO, '.github/acceptance.json'), 'utf8'))
    const criterion = ledger.criteria.find(entry => entry.id === 'repo-wide-comment-deletion')
    assert.ok(criterion, 'the comment-deletion criterion must stay registered')
    assert.match(criterion.command, /verify-diff-hygiene\.mjs/u)
    assert.equal(criterion.negativeExpectExit, 1)
    assert.match(criterion.negativeCommand, /verify-diff-hygiene\.mjs/u)
    assert.match(criterion.negativeExpectOutput, /\[comment\]/u)
  })

  it('carries open and failing retro guards into the next delivery and refuses guard removal', t => {
    const { repo, base, spec, json, review, blocker } = setup(t)
    const file = json('task', { criteria: spec.criteria })
    const release = ['--project', '--base', base]
    expectReport(repo, 0, '--record', '--spec', file)
    expectReport(repo, 0, '--record', ...review(blocker))
    commitAll(repo, 'open P0')
    assert.equal(expectReport(repo, 1, ...release).failures[0].reason, 'unclosed_blocker')
    const guarded = { ...blocker, ...guardForFile }
    expectReport(repo, 0, '--record', ...review(guarded))
    commitAll(repo, 'add guard')
    assert.equal(expectReport(repo, 0, ...review(guarded)).blockers[0].guarded, true)
    assert.equal(expectReport(repo, 0, ...release).ready, true)
    write(repo, 'src/a.mjs', 'export const a = 2\n')
    commitAll(repo, 'reintroduce regression')
    for (const args of [review(guarded), ['--spec', file], release]) {
      assert.equal(expectReport(repo, 1, ...args).failures[0].reason, 'guard_failed')
    }
    const current = JSON.parse(readFileSync(join(repo, ledger)))
    current.blockers = []
    write(repo, ledger, JSON.stringify(current))
    commitAll(repo, 'silently drop the guard')
    assert.equal(expectReport(repo, 1, ...release).failures[0].reason, 'frozen_rule_changed')
  })

  it('keeps pending manual checks until an unambiguous sign-off', t => {
    const { repo, base, criterion, json } = setup(t)
    const gate = { id: 'layout', requirement: 'Check a device', kind: 'manual_gate', inspector: 'release', pendingReason: 'Need phone' }
    const input = g => ['--spec', json('ui', { criteria: [criterion, g] })]
    expectReport(repo, 0, '--record', ...input(gate))
    commitAll(repo, 'pending sign-off')
    const release = ['--project', '--base', base]
    assert.equal(expectReport(repo, 1, ...release).failures[0].reason, 'unsigned_manual_gate')
    const signed = { ...gate, signedOffBy: 'tester', evidence: 'review:375' }
    assert.equal(invoke(repo, '--record', ...input(signed)).code, 2)
    delete signed.pendingReason
    expectReport(repo, 0, '--record', ...input(signed))
    commitAll(repo, 'sign off')
    assert.equal(expectReport(repo, 0, ...release).manualSigned, 1)
  })

  it('promotes separate one-off occurrences and never counts the same review twice', t => {
    const { repo, base, json, spec, blocker, review } = setup(t)
    expectReport(repo, 0, '--record', '--spec', json('config', spec))
    const first = { ...blocker, severity: 'P2' }
    const second = { ...first, evidence: ['session:s2'] }
    for (const item of [first, first]) expectReport(repo, 0, '--record', ...review(item))
    commitAll(repo, 'one observation')
    assert.equal(expectReport(repo, 0, '--project', '--base', base).blockers[0].requiresGuard, false)
    for (const item of [second, second]) expectReport(repo, 0, '--record', ...review(item))
    commitAll(repo, 'repeat observation')
    const state = JSON.parse(readFileSync(join(repo, ledger))).blockers[0]
    assert.equal(state.occurrences, 2)
    assert.deepEqual(state.evidence, ['session:s1', 'session:s2'])
    assert.equal(expectReport(repo, 1, '--project', '--base', base).failures[0].reason, 'unclosed_blocker')
  })

  it('does not execute inputs on registration or trust an ignored project file', t => {
    const { repo, base, spec, json, outside } = setup(t)
    const marker = join(outside, 'ran')
    spec.criteria[0].command = `echo ran > "${marker}"`
    write(repo, '.gitignore', ledger + '\n')
    commitAll(repo, 'ignore rules')
    expectReport(repo, 0, '--record', '--spec', json('task', spec))
    assert.equal(expectReport(repo, 1, '--project', '--base', base).failures[0].reason, 'uncommitted_project')
    assert.equal(existsSync(marker), false)
  })

  it('requires a base and catches a title-only edit to a coupled version file', t => {
    const { repo, spec, json } = setup(t)
    write(repo, 'README.md', '# App\nVersion 1\n')
    commitAll(repo, 'add readme')
    const base = git(repo, 'rev-parse', 'HEAD').trim()
    const rule = { when: ['cli.mjs'], require: ['README.md'], command: 'cat README.md', expectOutput: 'Version 2' }
    const file = json('version', { ...spec, coupled: [rule] })
    expectReport(repo, 0, '--record', '--spec', file)
    write(repo, 'cli.mjs', readFileSync(join(repo, 'cli.mjs'), 'utf8') + '\n')
    write(repo, 'README.md', '# New title\nVersion 1\n')
    commitAll(repo, 'update title only')
    assert.equal(expectReport(repo, 1, '--spec', file).failures[0].reason, 'missing_base')
    assert.equal(expectReport(repo, 1, '--project', '--base', base).failures[0].reason, 'coupled_content_failed')
    write(repo, 'README.md', '# New title\nVersion 2\n')
    commitAll(repo, 'fix docs')
    assert.equal(expectReport(repo, 0, '--project', '--base', base).ready, true)
  })
})
