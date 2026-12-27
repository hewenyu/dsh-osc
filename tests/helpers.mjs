import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const SCRIPTS = resolve(REPO, 'skills/sustainable-engineering/scripts')
export const TEMPLATES = resolve(SCRIPTS, '../templates')
export const STEWARD_SCRIPTS = resolve(REPO, 'skills/doc-stewardship/scripts')
export const STEWARD_TEMPLATES = resolve(STEWARD_SCRIPTS, '../templates')
export const UNSLOP_SCRIPTS = resolve(REPO, 'skills/unslop/scripts')
export const REVIEW_SCRIPTS = resolve(REPO, 'skills/adversarial-review/scripts')
export const ACCEPTANCE_SCRIPTS = resolve(REPO, 'skills/acceptance-gate/scripts')
export const NOTES = '.agents/notes'
export const TIMEOUT = 30_000

export function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sustainable-engineering-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function write(root, path, content) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

export const read = (root, path) => readFileSync(join(root, path), 'utf8')
export const fingerprint = (ruleId, text) => createHash('sha256').update(`${ruleId}\0${text.trim().replace(/\s+/gu, ' ')}`).digest('hex').slice(0, 16)

export function runAt(scriptDir, script, args, cwd, env = process.env) {
  const result = spawnSync(process.execPath, [join(scriptDir, script), ...args], { cwd, encoding: 'utf8', timeout: TIMEOUT, env })
  assert.equal(result.error, undefined, `${script} did not finish: ${result.error?.message}`)
  return { code: result.status, out: result.stdout, err: result.stderr }
}

export const run = (script, args, cwd, env = process.env) => runAt(SCRIPTS, script, args, cwd, env)
export const runSteward = (script, args, cwd, env = process.env) => runAt(STEWARD_SCRIPTS, script, args, cwd, env)
export const runUnslop = (script, args, cwd, env = process.env) => runAt(UNSLOP_SCRIPTS, script, args, cwd, env)
export const runReview = (script, args, cwd, env = process.env) => runAt(REVIEW_SCRIPTS, script, args, cwd, env)
export const runAcceptance = (script, args, cwd, env = process.env) => runAt(ACCEPTANCE_SCRIPTS, script, args, cwd, env)

export function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', timeout: TIMEOUT })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

export function commitAll(dir, message = 'commit') {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '--allow-empty', '-m', message)
}

export function copyTree(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name)
    const to = join(dest, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else copyFileSync(from, to)
  }
}

export const implemented = (title = 'Use one config loader') => `# Agent Note: ${title}

Status: implemented

## Problem

Two loaders disagreed on defaults.

## Decision

\`config/load\` is the only loader.

## Alternatives considered

- **Keep both loaders.** Rejected: defaults drift.

## Consequences

One read path for configuration.
`

/** Parse constrained YAML frontmatter (plain scalars, quoted strings, and > / | block scalars) and reject illegal unquoted ": ". */
export function parseSkillFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text)
  if (!match) throw new Error('missing YAML frontmatter delimiter')
  const lines = match[1].split('\n')
  const map = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const kv = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/u.exec(line)
    if (!kv) throw new Error(`invalid YAML mapping line ${i + 1}: ${line}`)
    const [, key, rawVal = ''] = kv
    const val = rawVal.trim()
    if (/^[>|][+-]?$/u.test(val)) {
      const body = []
      while (i + 1 < lines.length && (/^[ \t]+\S/u.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        body.push(lines[++i].trim())
      }
      if (body.filter(Boolean).length === 0) throw new Error(`empty block scalar for ${key}`)
      map[key] = body.filter(Boolean).join(' ')
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      map[key] = val.slice(1, -1)
    } else {
      if (val.length === 0) throw new Error(`empty scalar for ${key}`)
      if (/:(?:\s|$)/u.test(val) || /^[[\]{}&*!|>%@`]/u.test(val)) {
        throw new Error(`illegal unquoted YAML scalar for ${key}: ${val}`)
      }
      map[key] = val
    }
  }
  return map
}
