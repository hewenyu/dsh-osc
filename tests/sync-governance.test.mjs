import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run, sandbox, write } from './helpers.mjs'

describe('sync-governance', () => {
  it('detects outdated, modified, and missing vendored scripts, upgrades them with --apply, and stays clean after sync', (t) => {
    const dir = sandbox(t)
    const srcA = join(dir, 'src-a')
    const srcB = join(dir, 'src-b')
    write(srcA, 'alpha.mjs', '#!/usr/bin/env node\n// core v1.4.0\nconsole.log("alpha-new")\n')
    write(srcA, 'beta.mjs', '#!/usr/bin/env node\n// core v1.4.0\nconsole.log("beta")\n')
    write(srcB, 'gamma.mjs', '#!/usr/bin/env node\n// extra v1.2.0\nconsole.log("gamma")\n')

    const repo = sandbox(t)
    write(repo, 'scripts/governance/alpha.mjs', '#!/usr/bin/env node\n// core v1.3.0\nconsole.log("alpha-old")\n')

    const drift = run('sync-governance.mjs', ['--root', repo, '--source', srcA, '--source', srcB, '--check'], repo)
    assert.equal(drift.code, 1)
    assert.match(drift.err, /alpha\.mjs: target v1\.3\.0 != source v1\.4\.0/u)

    const driftAll = run('sync-governance.mjs', ['--root', repo, '--source', srcA, '--source', srcB, '--all', '--check', '--json'], repo)
    assert.equal(driftAll.code, 1)
    const parsed = JSON.parse(driftAll.out)
    assert.equal(parsed.drifted.length, 3)

    const applied = run('sync-governance.mjs', ['--root', repo, '--source', srcA, '--add', 'beta.mjs', '--apply'], repo)
    assert.equal(applied.code, 0, applied.err)
    assert.match(applied.out, /alpha\.mjs: v1\.3\.0 -> v1\.4\.0/u)
    assert.match(applied.out, /beta\.mjs: added -> v1\.4\.0/u)
    if (process.platform !== 'win32') {
      assert.ok((statSync(join(repo, 'scripts/governance/alpha.mjs')).mode & 0o111) !== 0)
    }

    const clean = run('sync-governance.mjs', ['--root', repo, '--source', srcA, '--check'], repo)
    assert.equal(clean.code, 0, clean.err)

    write(repo, 'scripts/governance/beta.mjs', '#!/usr/bin/env node\n// core v1.4.0\nconsole.log("tampered")\n')
    const tampered = run('sync-governance.mjs', ['--root', repo, '--source', srcA, '--check'], repo)
    assert.equal(tampered.code, 1)
    assert.match(tampered.err, /v1\.4\.0 \(modified\)/u)
  })

  it('negative control: exits 2 on empty target without --allow-empty, unknown --add, conflicting sources, or escaping --target', (t) => {
    const dir = sandbox(t)
    const src1 = join(dir, 'src1')
    const src2 = join(dir, 'src2')
    write(src1, 'dup.mjs', '#!/usr/bin/env node\n// s v1.0.0\n')
    write(src2, 'dup.mjs', '#!/usr/bin/env node\n// s v1.1.0\n')
    const repo = sandbox(t)

    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1], repo).code, 2)
    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1, '--allow-empty'], repo).code, 0)
    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1, '--add', 'ghost.mjs'], repo).code, 2)
    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1, '--source', src2], repo).code, 2)
    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1, '--target', '../escape'], repo).code, 2)
    assert.equal(run('sync-governance.mjs', ['--root', repo, '--source', src1, '--check', '--apply'], repo).code, 2)
  })
})
