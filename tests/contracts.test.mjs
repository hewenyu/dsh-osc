import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  commitAll,
  copyTree,
  git,
  NOTES,
  parseSkillFrontmatter,
  REPO,
  REVIEW_SCRIPTS,
  run,
  runAt,
  sandbox,
  SCRIPTS,
  STEWARD_SCRIPTS,
  TEMPLATES,
  TIMEOUT,
  UNSLOP_SCRIPTS,
  write,
} from './helpers.mjs'

const SCRIPT_NAMES = ['verify-doc-budgets.mjs', 'verify-agent-notes.mjs', 'ratchet-baseline.mjs', 'verify-md-links.mjs']
const MARKETPLACE = JSON.parse(readFileSync(join(REPO, '.claude-plugin/marketplace.json'), 'utf8'))
const ALL_SCRIPTS = MARKETPLACE.plugins.flatMap((plugin) => {
  const scriptsDir = join(REPO, plugin.skills[0], 'scripts')
  if (!existsSync(scriptsDir)) return []
  return readdirSync(scriptsDir)
    .filter(name => name.endsWith('.mjs'))
    .sort()
    .map(script => ({ dir: scriptsDir, script, skill: plugin.name, version: plugin.version }))
})

describe('every script', () => {
  it('discovers all 10 scripts with matching per-script test suites', () => {
    assert.equal(ALL_SCRIPTS.length, 10)
    for (const { script } of ALL_SCRIPTS) {
      const testPath = join(REPO, 'tests', script.replace(/\.mjs$/u, '.test.mjs'))
      assert.ok(existsSync(testPath), `missing test file ${testPath}`)
    }
  })

  for (const { dir: scriptDir, script, skill, version } of ALL_SCRIPTS) {
    it(`${script} prints --help with exit 0 and rejects unknown flags with exit 2`, (t) => {
      const dir = sandbox(t)
      const help = runAt(scriptDir, script, ['--help'], dir)
      assert.equal(help.code, 0)
      assert.match(help.out, /^Usage: /u)
      assert.match(help.out, /Exit codes:/u)
      const bad = runAt(scriptDir, script, ['--definitely-not-a-flag'], dir)
      assert.equal(bad.code, 2)
      assert.match(bad.err, /unknown argument/u)
    })

    it(`${script} carries the version header and prints it with --version`, (t) => {
      const dir = sandbox(t)
      assert.equal(readFileSync(join(scriptDir, script), 'utf8').split('\n')[1], `// ${skill} v${version}`)
      const printed = runAt(scriptDir, script, ['--version'], dir)
      assert.equal(printed.code, 0)
      assert.match(printed.out, new RegExp(`\\(${skill}\\) ${version.replaceAll('.', '\\.')}`, 'u'))
    })
  }

  it('keeps globSource byte-identical across all 8 glob-using scripts', () => {
    const globScripts = ALL_SCRIPTS
      .map(({ dir, script }) => join(dir, script))
      .filter(filePath => readFileSync(filePath, 'utf8').includes('function globSource('))
    assert.equal(globScripts.length, 8)
    const extractGlobSource = (filePath) => {
      const src = readFileSync(filePath, 'utf8')
      const start = src.indexOf('function globSource(')
      assert.notEqual(start, -1, `globSource missing in ${filePath}`)
      const end = src.indexOf('\n}', start)
      assert.notEqual(end, -1, `unterminated globSource in ${filePath}`)
      return src.slice(start, end + 2)
    }
    const canonical = extractGlobSource(globScripts[0])
    for (const file of globScripts.slice(1)) {
      assert.equal(extractGlobSource(file), canonical, `globSource drifted in ${file}`)
    }
    class UsageError extends Error {}
    const samples = [
      ['src/**/*.{ts,tsx}', ['src/a.ts', 'src/deep/b.tsx', 'src/c.js', 'lib/a.ts'], [true, true, false, false]],
      ['**/AGENTS.md', ['AGENTS.md', 'docs/AGENTS.md', 'a/b/AGENTS.md', 'docs/AGENTS.mdx'], [true, true, true, false]],
      ['skills/*/scripts/*.mjs', ['skills/unslop/scripts/verify-diff-hygiene.mjs', 'skills/a/b/scripts/x.mjs', 'skills/unslop/SKILL.md'], [true, false, false]],
      ['src/file?.ts', ['src/file1.ts', 'src/file12.ts', 'src/file/.ts'], [true, false, false]],
      ['dir/a+b(1).ts', ['dir/a+b(1).ts', 'dir/aab(1).ts'], [true, false]],
    ]
    for (const file of globScripts) {
      const fnBody = extractGlobSource(file)
      const compile = new Function('UsageError', `${fnBody}; return globSource`)(UsageError)
      for (const [glob, candidates, expected] of samples) {
        const re = new RegExp(`^${compile(glob)}$`, 'u')
        assert.deepEqual(candidates.map(c => re.test(c)), expected, `glob behavior drifted for ${glob} in ${file}`)
      }
      for (const bad of ['src/{a,{b,c}}', 'src/{unclosed', 'src/{a,}', 'src/a}']) {
        assert.throws(() => compile(bad), UsageError, `expected UsageError for ${bad} in ${file}`)
      }
    }
  })
})

describe('templates compose into the adoption rungs', () => {
  const copyScripts = (dir, names) => {
    for (const name of names) {
      mkdirSync(join(dir, 'scripts/governance'), { recursive: true })
      copyFileSync(join(SCRIPTS, name), join(dir, 'scripts/governance', name))
    }
  }
  const node = (dir, script, ...args) => {
    const result = spawnSync(process.execPath, [`scripts/governance/${script}`, ...args], { cwd: dir, encoding: 'utf8', timeout: TIMEOUT })
    return { code: result.status, out: result.stdout, err: result.stderr }
  }
  const day1 = (dir) => {
    write(dir, 'AGENTS.md', readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8'))
    write(dir, 'CLAUDE.md', '@AGENTS.md\n')
    write(dir, `${NOTES}/README.md`, readFileSync(join(TEMPLATES, 'agent-notes-README.md'), 'utf8'))
    write(dir, `${NOTES}/implemented/architecture/2026-01-05-sqlite-not-redis-for-job-state.md`, readFileSync(join(TEMPLATES, 'agent-note-implemented.md'), 'utf8'))
  }

  it('the root AGENTS.md template carries the always-loaded design rules and every gate command', () => {
    const text = readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8')
    assert.match(text, /## Before designing a change/u)
    assert.match(text, /rg -l -i "<module or concept>" \.agents\/notes\/\{implemented,rejected,proposed\} \| xargs head -n 3/u)
    assert.match(text, /Never re-propose a rejected option/u)
    assert.match(text, /Mock only external boundaries/u)
    for (const script of SCRIPT_NAMES) assert.match(text, new RegExp(`node scripts/governance/${script.replace('.', '\\.')}`, 'u'))
  })

  it('Day 1: AGENTS.md, CLAUDE.md, notes README, and one note pass the notes check', (t) => {
    const dir = sandbox(t)
    day1(dir)
    copyScripts(dir, ['verify-agent-notes.mjs'])
    const result = node(dir, 'verify-agent-notes.mjs')
    assert.equal(result.code, 0, result.err)
  })

  it('Week 1: the Day 1 files plus docs pass budgets, notes, and links, before and after a base exists', (t) => {
    const dir = sandbox(t)
    day1(dir)
    write(dir, 'docs/AGENTS.md', readFileSync(join(TEMPLATES, 'docs-AGENTS.md'), 'utf8'))
    write(dir, 'docs/CLAUDE.md', '@AGENTS.md\n')
    write(dir, 'docs/architecture.md', '# Architecture\n\nOne-page map.\n')
    write(dir, 'scripts/governance/doc-budgets.manifest.json', readFileSync(join(TEMPLATES, 'doc-budgets.manifest.json'), 'utf8'))
    const week1Scripts = ['verify-doc-budgets.mjs', 'verify-agent-notes.mjs', 'verify-md-links.mjs', 'verify-governance-tree.mjs']
    copyScripts(dir, week1Scripts)
    for (const script of week1Scripts) {
      const result = node(dir, script)
      assert.equal(result.code, 0, `${script}: ${result.err}`)
    }
    git(dir, 'init', '-q')
    commitAll(dir, 'week 1')
    assert.equal(node(dir, 'verify-doc-budgets.mjs', '--base', 'HEAD').code, 0)
    assert.equal(node(dir, 'verify-agent-notes.mjs', '--base', 'HEAD').code, 0)
    assert.equal(node(dir, 'verify-governance-tree.mjs', '--base', 'HEAD').code, 0)

    write(dir, 'AGENTS.md', `${readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8')}\n\`\`\`sh\nnode tools/ratchet-baseline.mjs\n\`\`\`\n`)
    const nonCanonical = node(dir, 'verify-governance-tree.mjs')
    assert.equal(nonCanonical.code, 1)
    assert.match(nonCanonical.err, /missing script "tools\/ratchet-baseline\.mjs"/u)
    write(dir, 'AGENTS.md', readFileSync(join(TEMPLATES, 'AGENTS.md'), 'utf8'))

    write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify({ baseline: 'scripts/governance/ratchet.baseline.json', rules: [] }))
    const missingAdopted = node(dir, 'verify-governance-tree.mjs')
    assert.equal(missingAdopted.code, 1)
    assert.match(missingAdopted.err, /missing script "scripts\/governance\/ratchet-baseline\.mjs"/u)

    unlinkSync(join(dir, 'scripts/governance/ratchet.config.json'))
    write(dir, 'scripts/governance/ratchet.baseline.json', '{}\n')
    const missingBaselineOnly = node(dir, 'verify-governance-tree.mjs')
    assert.equal(missingBaselineOnly.code, 1)
    assert.match(missingBaselineOnly.err, /missing script "scripts\/governance\/ratchet-baseline\.mjs"/u)

    unlinkSync(join(dir, 'scripts/governance/ratchet.baseline.json'))
    copyScripts(dir, ['ratchet-baseline.mjs'])
    write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify({
      baseline: 'scripts/governance/ratchet.baseline.json',
      rules: [{ id: 'no-any-cast', pattern: '\\bas\\s+any\\b', include: ['src/**/*.ts'], allowEmpty: true }],
    }))
    assert.equal(node(dir, 'ratchet-baseline.mjs', '--init').code, 0)
    const installedOk = node(dir, 'verify-governance-tree.mjs')
    assert.equal(installedOk.code, 0, installedOk.err)
    commitAll(dir, 'adopt ratchet')

    git(dir, 'rm', '-q', 'scripts/governance/ratchet-baseline.mjs', 'scripts/governance/ratchet.config.json', 'scripts/governance/ratchet.baseline.json')
    const removedAfterAdoption = node(dir, 'verify-governance-tree.mjs', '--base', 'HEAD')
    assert.equal(removedAfterAdoption.code, 1)
    assert.match(removedAfterAdoption.err, /missing script "scripts\/governance\/ratchet-baseline\.mjs"/u)
  })

  it('the workflow templates skip the ratchet until adopted and keep GitHub expressions out of shell text', () => {
    const template = readFileSync(join(TEMPLATES, 'github-actions-governance.yml'), 'utf8')
    assert.match(template, /if \[ ! -f scripts\/governance\/ratchet\.baseline\.json \]/u)
    for (const file of [join(TEMPLATES, 'github-actions-governance.yml'), join(REPO, '.github/workflows/verify.yml')]) {
      for (const line of readFileSync(file, 'utf8').split('\n').filter(item => item.includes('${{'))) {
        assert.match(line, /^\s*(?:[A-Z_]+|node-version):\s*\$\{\{[^}]*\}\}\s*$/u, `${file}: ${line}`)
      }
    }
    assert.match(readFileSync(join(TEMPLATES, 'lefthook.yml'), 'utf8'), /\[ ! -f scripts\/governance\/ratchet\.baseline\.json \] && \[ ! -f scripts\/governance\/ratchet\.config\.json \]; \} \|\|/u)
  })

  describe('the workflow template ratchet step, executed', () => {
    const template = readFileSync(join(TEMPLATES, 'github-actions-governance.yml'), 'utf8').split('\n')
    const start = template.findIndex(line => line.includes('- name: Legacy ratchet'))
    const runLine = template.findIndex((line, index) => index > start && /^\s*run: \|\s*$/u.test(line))
    const indent = template[runLine + 1].match(/^\s*/u)[0]
    const body = []
    for (const line of template.slice(runLine + 1)) {
      if (line.trim() !== '' && !line.startsWith(indent)) break
      body.push(line.slice(indent.length))
    }
    const step = body.join('\n')
    const RATCHET_CONFIG = { baseline: 'scripts/governance/ratchet.baseline.json', rules: [{ id: 'no-any-cast', pattern: '\\bas\\s+any\\b', include: ['src/**/*.ts'] }] }

    const repo = (t, { adopt }) => {
      const dir = sandbox(t)
      write(dir, 'src/a.ts', 'const x = y as any\n')
      copyScripts(dir, ['ratchet-baseline.mjs'])
      if (adopt) {
        write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify(RATCHET_CONFIG))
        assert.equal(node(dir, 'ratchet-baseline.mjs', '--init').code, 0)
      }
      git(dir, 'init', '-q')
      commitAll(dir, 'main')
      git(dir, 'checkout', '-q', '-b', 'topic')
      return dir
    }
    const runStep = (dir, extraEnv = {}) => {
      const result = spawnSync('bash', ['-e', '-c', step], {
        cwd: dir, encoding: 'utf8', timeout: TIMEOUT,
        env: { ...process.env, GOV_BASE: 'main', PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`, ...extraEnv },
      })
      return { code: result.status, out: result.stdout, err: result.stderr }
    }

    it('extracts a non-empty step body that calls the checker with --base and override support', () => {
      assert.match(step, /if \[ -n "\$GOV_BASE" \]; then set -- "\$@" --base "\$GOV_BASE"; fi/u)
      assert.match(step, /if \[ -n "\$BASE_REF" \] && \[ "\$OVERRIDE" = "true" \]; then set -- "\$@" --allow-loosening; fi/u)
      assert.match(step, /node scripts\/governance\/ratchet-baseline\.mjs "\$@"/u)
    })

    it('passes --allow-loosening only when BASE_REF is set and OVERRIDE is true', (t) => {
      const dir = repo(t, { adopt: true })
      write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify({ ...RATCHET_CONFIG, exclude: ['src/ignored.ts'] }))
      commitAll(dir, 'loosen ratchet config')
      const denied = runStep(dir, { BASE_REF: 'main', OVERRIDE: 'false' })
      assert.equal(denied.code, 1, denied.out)
      assert.match(denied.err, /loosens the ratchet/u)
      const allowed = runStep(dir, { BASE_REF: 'main', OVERRIDE: 'true' })
      assert.equal(allowed.code, 0, allowed.err)
      assert.match(allowed.out, /loosening allowed by --allow-loosening/u)
    })

    it('never adopted, here or at the base: skipped with exit 0', (t) => {
      const dir = repo(t, { adopt: false })
      const result = runStep(dir)
      assert.equal(result.code, 0, result.err)
      assert.match(result.out, /ratchet not adopted: skipped/u)
    })

    it('adopted and unchanged: runs the check and exits 0', (t) => {
      const dir = repo(t, { adopt: true })
      const result = runStep(dir)
      assert.equal(result.code, 0, result.err)
      assert.match(result.out, /nothing loosened since main/u)
    })

    it('negative control: adopted, then the baseline deleted and a violation added, fails', (t) => {
      const dir = repo(t, { adopt: true })
      git(dir, 'rm', '-q', 'scripts/governance/ratchet.baseline.json')
      write(dir, 'src/b.ts', 'const k = j as any\n')
      commitAll(dir, 'drop the baseline')
      const result = runStep(dir)
      assert.notEqual(result.code, 0, result.out)
      assert.match(result.err, /baseline not found/u)
    })

    it('negative control: adopted, then config and baseline both deleted, fails', (t) => {
      const dir = repo(t, { adopt: true })
      git(dir, 'rm', '-q', '-r', 'scripts/governance/ratchet.baseline.json', 'scripts/governance/ratchet.config.json')
      commitAll(dir, 'drop the ratchet')
      const result = runStep(dir)
      assert.notEqual(result.code, 0, result.out)
      assert.match(result.err, /config not found/u)
    })

    it('negative control: adopted, then the baseline re-initialized with extra debt, exits 1', (t) => {
      const dir = repo(t, { adopt: true })
      write(dir, 'src/b.ts', 'const k = j as any\n')
      unlinkSync(join(dir, 'scripts/governance/ratchet.baseline.json'))
      assert.equal(node(dir, 'ratchet-baseline.mjs', '--init').code, 0)
      commitAll(dir, 'launder the baseline')
      const result = runStep(dir)
      assert.equal(result.code, 1, result.out)
      assert.match(result.err, /new fingerprint/u)
    })

    it('negative control: a config committed without a baseline fails', (t) => {
      const dir = repo(t, { adopt: false })
      write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify(RATCHET_CONFIG))
      commitAll(dir, 'config only')
      const result = runStep(dir)
      assert.notEqual(result.code, 0, result.out)
      assert.match(result.err, /baseline not found/u)
    })
  })

  describe('the README install snippet, executed', () => {
    const readme = readFileSync(join(REPO, 'README.md'), 'utf8')
    const snippet = readme.slice(readme.indexOf('DEST=~/.agents/skills'), readme.indexOf('\n```', readme.indexOf('DEST=~/.agents/skills')))
    const install = (t, gitBody) => {
      if (process.platform === 'win32') return t.skip('uses a POSIX shell stub')
      const home = sandbox(t)
      const temp = sandbox(t)
      const bin = sandbox(t)
      write(bin, 'git', `#!/bin/sh\n${gitBody}\n`)
      chmodSync(join(bin, 'git'), 0o755)
      const result = spawnSync('bash', ['-c', snippet], { encoding: 'utf8', timeout: TIMEOUT, env: { ...process.env, HOME: home, TMPDIR: temp, PATH: `${bin}${delimiter}${process.env.PATH}` } })
      return { code: result.status, home, leftovers: readdirSync(temp) }
    }

    it('installs the skill and removes its temporary clone', (t) => {
      const result = install(t, 'mkdir -p "$5/skills/sustainable-engineering" && echo skill > "$5/skills/sustainable-engineering/SKILL.md"')
      if (!result) return
      assert.equal(result.code, 0)
      assert.ok(existsSync(join(result.home, '.agents/skills/sustainable-engineering/SKILL.md')))
      assert.deepEqual(result.leftovers, [])
    })

    it('negative control: a failed clone keeps its exit status and still cleans up', (t) => {
      const result = install(t, 'exit 42')
      if (!result) return
      assert.equal(result.code, 42)
      assert.deepEqual(result.leftovers, [])
    })
  })

  it('the CODEOWNERS template protects the gates and the standing instructions', () => {
    const text = readFileSync(join(TEMPLATES, 'CODEOWNERS'), 'utf8')
    for (const path of ['/scripts/governance/', '/AGENTS.md', '/CLAUDE.md', '/.github/workflows/governance.yml']) {
      assert.match(text, new RegExp(`^${path.replaceAll('.', '\\.')}\\s+@`, 'mu'))
    }
  })

  it('keeps localization edits scoped to touched paragraphs across the guide and entry', () => {
    const scope = text => text.match(/calques in touched (paragraphs|sections)/iu)?.[1]
    for (const file of ['SKILL.md', 'references/stewardship-workflows.md']) {
      const text = readFileSync(join(REPO, 'skills/doc-stewardship', file), 'utf8')
      assert.equal(scope(text), 'paragraphs', file)
      assert.notEqual(scope(text.replaceAll('touched paragraphs', 'touched sections')), 'paragraphs')
    }
  })

  it('the plugin manifest exports all five independent skills with valid versions', () => {
    const marketplace = JSON.parse(readFileSync(join(REPO, '.claude-plugin/marketplace.json'), 'utf8'))
    const names = marketplace.plugins.map(p => p.name)
    assert.deepEqual(names, ['sustainable-engineering', 'doc-stewardship', 'unslop', 'adversarial-review', 'acceptance-gate'])
    for (const plugin of marketplace.plugins) {
      assert.match(plugin.version, /^\d+\.\d+\.\d+$/u)
      assert.equal(plugin.skills.length, 1)
      assert.ok(existsSync(join(REPO, plugin.skills[0], 'SKILL.md')))
    }
  })

  it('the ratchet template suppression rule flags unexplained, block-escaped, and whitespace-padded @ts-ignore while allowing explained comments and string literals', (t) => {
    const dir = sandbox(t)
    const cfg = JSON.parse(readFileSync(join(TEMPLATES, 'ratchet.config.json'), 'utf8'))
    const rule = cfg.rules.find(r => r.id === 'no-unexplained-ts-suppression')
    assert.ok(rule)
    write(dir, 'scripts/governance/ratchet.config.json', JSON.stringify({
      baseline: 'scripts/governance/ratchet.baseline.json',
      rules: [{ ...rule, allowEmpty: false }],
    }))
    write(dir, 'src/ok.ts', [
      '// @ts-expect-error: V8 bug in Node 24',
      '/* @ts-expect-error: V8 bug in Node 24 */',
      '/** @ts-expect-error: V8 bug in Node 24 */',
      "const tag = '@ts-ignore'",
      "const url = 'https://example.test/@ts-ignore'",
      'export const a = 1',
      '',
    ].join('\n'))
    assert.equal(run('ratchet-baseline.mjs', ['--init'], dir).code, 0)
    assert.equal(run('ratchet-baseline.mjs', [], dir).code, 0)

    for (const invalid of [
      '// @ts-ignore\nexport const b = 2\n',
      '/* @ts-ignore: */ const okay = 1;\nconst value: number = "bad";\n',
      '// @ts-ignore: todo    \nconst value: number = "bad";\n',
      '/** @ts-ignore */\nconst value: number = "bad";\n',
      '/** @ts-expect-error */\nconst value: number = "bad";\n',
      '/*\n @ts-ignore */\nconst value: number = "bad";\n',
    ]) {
      write(dir, 'src/bad.ts', invalid)
      const bad = run('ratchet-baseline.mjs', [], dir)
      assert.equal(bad.code, 1, `expected suppression failure for:\n${invalid}`)
      assert.match(bad.err, /no-unexplained-ts-suppression/u)
    }
  })
})

describe('five-skill suite standalone isolation', () => {
  const SKILLS = ['sustainable-engineering', 'doc-stewardship', 'unslop', 'adversarial-review', 'acceptance-gate']

  const walkMarkdown = (dir, out = []) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walkMarkdown(full, out)
      else if (entry.name.endsWith('.md')) out.push(full)
    }
    return out
  }

  it('negative control: frontmatter validator rejects unquoted colon-space scalars', () => {
    assert.throws(
      () => parseSkillFrontmatter('---\nname: x\ndescription: Strictly read-only: keeps findings.\n---\n# X\n'),
      /illegal unquoted YAML scalar/u,
    )
  })

  for (const skill of SKILLS) {
    it(`${skill} has valid YAML frontmatter, zero sibling links, and resolves all links when copied alone`, (t) => {
      const dir = sandbox(t)
      const dest = join(dir, 'skills', skill)
      copyTree(resolve(REPO, 'skills', skill), dest)

      const fm = parseSkillFrontmatter(readFileSync(join(dest, 'SKILL.md'), 'utf8'))
      assert.equal(fm.name, skill)
      assert.ok(typeof fm.description === 'string' && fm.description.length > 20)

      const siblings = SKILLS.filter(other => other !== skill)
      for (const md of walkMarkdown(dest)) {
        const text = readFileSync(md, 'utf8')
        for (const other of siblings) {
          assert.doesNotMatch(text, new RegExp(`\\.\\./${other}\\b`, 'u'), `${md} must not link to sibling skill ${other}`)
        }
      }

      const links = run('verify-md-links.mjs', ['--root', dir], dir)
      assert.equal(links.code, 0, `${skill} isolated link check failed: ${links.err}`)

      const isolatedScriptsDir = join(dest, 'scripts')
      if (existsSync(isolatedScriptsDir)) {
        for (const entry of readdirSync(isolatedScriptsDir)) {
          if (!entry.endsWith('.mjs')) continue
          const res = runAt(isolatedScriptsDir, entry, ['--version'], dir)
          assert.equal(res.code, 0, `${skill}/${entry} failed in isolation: ${res.err}`)
        }
      }
    })
  }

  function findReferenceWiringIssues(t, rootDir, manifestRelPath) {
    const manifest = JSON.parse(readFileSync(join(rootDir, manifestRelPath), 'utf8'))
    const probeDir = sandbox(t)
    copyTree(join(rootDir, 'skills'), join(probeDir, 'skills'))

    const refs = []
    const issues = []
    for (const skill of SKILLS) {
      const refsDir = join(probeDir, 'skills', skill, 'references')
      if (!existsSync(refsDir)) continue
      for (const entry of readdirSync(refsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue
        const relFromRepo = `skills/${skill}/references/${entry.name}`
        if (typeof manifest[relFromRepo] !== 'number') {
          issues.push(`unbudgeted reference: ${relFromRepo}`)
        }
        refs.push({ skill, name: entry.name, relFromRepo, relFromSkill: `references/${entry.name}` })
        unlinkSync(join(refsDir, entry.name))
      }
    }

    const linkRes = run('verify-md-links.mjs', ['--root', probeDir, '--no-anchors'], probeDir)
    const linkedFromEntry = new Set()
    for (const rawLine of linkRes.err.split('\n')) {
      const line = rawLine.replaceAll('\\', '/')
      const match = /^\s+(.+?):\d+:\s+.+?\s+->\s+missing\s+(.+)$/u.exec(line)
      if (match) linkedFromEntry.add(`${match[1]} -> ${match[2]}`)
    }

    for (const ref of refs) {
      if (!linkedFromEntry.has(`skills/${ref.skill}/SKILL.md -> ${ref.relFromRepo}`)) {
        issues.push(`unlinked reference in ${ref.skill}/SKILL.md: ${ref.relFromSkill}`)
      }
    }
    return issues
  }

  it('every skill reference file is budgeted in .github/doc-budgets.manifest.json and actively linked from its owning SKILL.md', (t) => {
    assert.deepEqual(findReferenceWiringIssues(t, REPO, '.github/doc-budgets.manifest.json'), [])
  })

  it('negative control: reference wiring check rejects unbudgeted, orphaned, HTML-commented, or code-wrapped reference links', (t) => {
    const dir = sandbox(t)
    copyTree(resolve(REPO, 'skills'), join(dir, 'skills'))
    const manifest = JSON.parse(readFileSync(join(REPO, '.github/doc-budgets.manifest.json'), 'utf8'))
    manifest['skills/unslop/references/commented-guide.md'] = 1000
    manifest['skills/unslop/references/code-guide.md'] = 1000
    write(dir, '.github/doc-budgets.manifest.json', JSON.stringify(manifest, null, 2))

    write(dir, 'skills/unslop/references/orphan-guide.md', '# Orphan\n')
    write(dir, 'skills/unslop/references/commented-guide.md', '# Commented\n')
    write(dir, 'skills/unslop/references/code-guide.md', '# Code\n')
    const unslopEntry = readFileSync(join(dir, 'skills/unslop/SKILL.md'), 'utf8')
    write(
      dir,
      'skills/unslop/SKILL.md',
      `${unslopEntry}\n<!-- [commented](references/commented-guide.md) -->\n\`[code](references/code-guide.md)\`\n`,
    )

    const issues = findReferenceWiringIssues(t, dir, '.github/doc-budgets.manifest.json')
    assert.ok(issues.includes('unbudgeted reference: skills/unslop/references/orphan-guide.md'))
    assert.ok(issues.includes('unlinked reference in unslop/SKILL.md: references/orphan-guide.md'))
    assert.ok(!issues.includes('unbudgeted reference: skills/unslop/references/commented-guide.md'))
    assert.ok(issues.includes('unlinked reference in unslop/SKILL.md: references/commented-guide.md'))
    assert.ok(issues.includes('unlinked reference in unslop/SKILL.md: references/code-guide.md'))
  })

  it('keeps entry SKILL.md word counts inside documented floor/ceiling ranges and passes repo self-governance checks', () => {
    const list = run('verify-doc-budgets.mjs', ['--root', REPO, '--manifest', '.github/doc-budgets.manifest.json', '--list'], REPO)
    assert.equal(list.code, 0, list.err)
    const counts = new Map()
    for (const line of list.out.split('\n')) {
      const m = /^(?:ok|OVER)\s+(\d+)\s+\/\s+(\d+)\s+\S+\s+(\S+)$/u.exec(line.trim())
      if (m) counts.set(m[3], Number(m[1]))
    }
    const core = counts.get('skills/sustainable-engineering/SKILL.md')
    assert.ok(core >= 900 && core <= 1500, `core SKILL.md word count ${core} outside 900..1500`)
    for (const skill of ['doc-stewardship', 'unslop', 'adversarial-review', 'acceptance-gate']) {
      const words = counts.get(`skills/${skill}/SKILL.md`)
      assert.ok(words >= 500 && words <= 800, `${skill} SKILL.md word count ${words} outside 500..800`)
    }
    const tree = run('verify-governance-tree.mjs', ['--root', REPO, '--bilingual', 'README.md:README.en.md'], REPO)
    assert.equal(tree.code, 0, tree.err)
    const ownership = runAt(STEWARD_SCRIPTS, 'docs-context.mjs', ['--root', REPO, '--manifest', '.github/docs-ownership.manifest.json', '--check'], REPO)
    assert.equal(ownership.code, 0, ownership.err)
  })

  it('replays all discovered scripts solo and paired, verifies table links and budgets, and checks all mapped files plus subtree AGENTS.md', (t) => {
    const discovered = []
    for (const skill of SKILLS) {
      const scriptsDir = join(REPO, 'skills', skill, 'scripts')
      if (!existsSync(scriptsDir)) continue
      for (const name of readdirSync(scriptsDir).sort()) {
        if (!name.endsWith('.mjs')) continue
        const testPath = `tests/${name.replace(/\.mjs$/u, '.test.mjs')}`
        assert.ok(existsSync(join(REPO, testPath)), `missing test file ${testPath}`)
        discovered.push({
          scriptPath: `skills/${skill}/scripts/${name}`,
          testPath,
          skillDoc: `skills/${skill}/SKILL.md`,
          maxBudget: skill === 'sustainable-engineering' ? 3600 : 2800,
        })
      }
    }
    assert.equal(discovered.length, 10)
    const readmeZhLines = readFileSync(join(REPO, 'README.md'), 'utf8').split(/\r?\n/u)
    const readmeEnLines = readFileSync(join(REPO, 'README.en.md'), 'utf8').split(/\r?\n/u)
    for (const { scriptPath, testPath, skillDoc, maxBudget } of discovered) {
      const baseName = scriptPath.split('/').pop()
      const linkRowRe = new RegExp(`^\\|\\s*\\[\`${baseName.replaceAll('.', '\\.')}\`\\]\\(${scriptPath.replaceAll('.', '\\.')}\\)\\s*\\|`, 'mu')
      for (const paths of [[scriptPath], [scriptPath, testPath]]) {
        const res = runAt(STEWARD_SCRIPTS, 'docs-context.mjs', [
          '--root', REPO,
          '--manifest', '.github/docs-ownership.manifest.json',
          '--context', ...paths,
          '--role', 'doc-steward',
          '--json',
        ], REPO)
        assert.equal(res.code, 0, `${paths.join(' + ')}: ${res.err}`)
        const data = JSON.parse(res.out)
        assert.equal(data.overBudget, false, `${paths.join(' + ')} over budget`)
        assert.ok(Number.isSafeInteger(data.maxContextWords) && data.maxContextWords === maxBudget, `${paths.join(' + ')} budget ${data.maxContextWords} !== ${maxBudget}`)
        assert.ok(data.readList.some(i => i.category === 'instructions' && i.path === 'AGENTS.md'))
        assert.ok(!data.readList.some(i => i.path === 'skills/sustainable-engineering/templates/AGENTS.md'))
        assert.ok(data.readList.some(i => i.category === 'role-read' && i.path === '.agents/notes/README.md'))
        assert.ok(data.readList.some(i => i.category === 'owner-doc' && i.path === skillDoc))
        assert.ok(data.readList.some(i => i.category === 'coupled' && i.path === '.claude-plugin/marketplace.json'))
        assert.ok(data.readList.some(i => i.category === 'rationale' && i.path.endsWith('#decision')))
        assert.ok(data.readList.some(i => i.category === 'rationale' && i.path.endsWith('#alternatives-considered')))
        const zhSlice = data.readList.find(i => i.category === 'owner-doc' && i.path.startsWith('README.md#'))
        const enSlice = data.readList.find(i => i.category === 'owner-doc' && i.path.startsWith('README.en.md#'))
        assert.ok(zhSlice && enSlice, `missing bilingual README slices for ${paths.join(' + ')}`)
        const zhText = readmeZhLines.slice(zhSlice.startLine - 1, zhSlice.endLine).join('\n')
        const enText = readmeEnLines.slice(enSlice.startLine - 1, enSlice.endLine).join('\n')
        assert.match(zhText, linkRowRe, `README.md slice missing table link row for ${scriptPath}`)
        assert.match(enText, linkRowRe, `README.en.md slice missing table link row for ${scriptPath}`)
      }
    }

    const tracked = git(REPO, 'ls-files', '-z').split('\0').filter(Boolean)
    let mappedCount = 0
    for (const file of tracked) {
      const res = runAt(STEWARD_SCRIPTS, 'docs-context.mjs', [
        '--root', REPO,
        '--manifest', '.github/docs-ownership.manifest.json',
        '--context', file,
        '--role', 'doc-steward',
        '--json',
      ], REPO)
      assert.equal(res.code, 0, `${file} failed: ${res.err}`)
      const data = JSON.parse(res.out)
      assert.ok(!data.readList.some(i => /skills\/[^/]+\/templates\/AGENTS\.md$/u.test(i.path)), `${file} loaded template AGENTS.md`)
      if (data.unmappedPaths.length === 0) mappedCount++
    }
    assert.ok(mappedCount >= 56, `expected at least 56 mapped files, got ${mappedCount}`)

    const sub = sandbox(t)
    write(sub, 'AGENTS.md', '# Root\n')
    write(sub, 'skills/demo/templates/AGENTS.md', '# Starter\n')
    write(sub, 'skills/demo/AGENTS.md', '# Subtree\n')
    write(sub, 'skills/demo/templates/item.md', '# Item\n')
    write(sub, 'm.json', JSON.stringify({ version: 1, owners: [{ id: 'd', paths: ['skills/demo/**'], docs: ['AGENTS.md'] }] }))
    const subRes = runAt(STEWARD_SCRIPTS, 'docs-context.mjs', ['--root', sub, '--manifest', 'm.json', '--context', 'skills/demo/templates/item.md', '--json'], sub)
    assert.equal(subRes.code, 0, subRes.err)
    const subPaths = JSON.parse(subRes.out).readList.map(i => i.path)
    assert.ok(subPaths.includes('skills/demo/AGENTS.md'))
    assert.ok(!subPaths.includes('skills/demo/templates/AGENTS.md'))
  })
})
