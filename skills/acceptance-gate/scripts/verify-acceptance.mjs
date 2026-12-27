#!/usr/bin/env node
// acceptance-gate v1.0.0
/**
 * verify-acceptance: enforce pre-delivery acceptance matrices (1:1 requirements to executed
 * commands, negative controls, coupled-file parity, prior-round regression suites, explicit
 * manual gates) and 100%-coverage session/rework retrospectives without mutating the worktree.
 *
 * Uses isolated external TMPDIR, pipefail shell execution on POSIX, and symlink-safe root
 * containment checks. Zero dependencies; Node.js >= 24.
 *
 * Exit codes: 0 ok, 1 acceptance or retrospective failure or worktree drift, 2 usage/schema error.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const VERSION = '1.0.0'
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2'])
const VALID_CATEGORIES = new Set([
  'coupled_contract_config_drift',
  'fix_induced_regression',
  'fake_green_unrun_verification',
  'env_os_ci_asymmetry',
  'concurrency_lifecycle_and_security',
  'dirty_state_worktree_collision',
  'requirement_scope_drift',
  'stale_context_memory_rot',
  'visual_ux_and_external_gate',
  'over_engineering_and_trust_noise',
])
const HELP = `Usage: node verify-acceptance.mjs [--root <dir>] [--timeout-ms <n>] [--json]
         (--snapshot <out-file> | --verify-clean <snapshot-file> | --spec <acceptance.json> | --retro <retro.json>)
         [--base <git-ref>] [--check-snapshot <snapshot-file>] [--require-clean]
         [--require-negative-controls] [--require-signoff] [--out <report.json>]

Enforce pre-delivery acceptance matrices and 100%-coverage AI session retrospectives.

Options:
  --root <dir>                     Repository root (default: cwd).
  --snapshot <out-file>            Save a pre-check snapshot outside --root and exit 0.
  --verify-clean <snapshot-file>   Verify the repository still matches <snapshot-file>.
  --spec <acceptance.json>         Verify requirements, negative controls, coupled paths,
                                   regression suite, and manual sign-off gates.
  --retro <retro.json>             Verify 100%-coverage retrospective ledger and guardrails.
  --base <git-ref>                 Git base ref for coupled-path checks (--spec).
  --check-snapshot <snapshot-file> Compare final state against snapshot (--spec/--retro).
  --require-clean                  Require git status --porcelain empty before and after.
  --require-negative-controls      Fail executed criteria missing negativeCommand (--spec).
  --require-signoff                Fail unsigned manual_gate criteria (--spec).
  --out <report.json>              Write JSON report outside --root (--spec/--retro).
  --timeout-ms <n>                 Per-command timeout in ms (default: 15000).
  --json                           Emit machine-readable JSON.
  --version                        Print the version.
  -h, --help                       Show this help.

Exit codes: 0 ok, 1 acceptance/retro failure or worktree drift, 2 usage, schema, or environment error.`

class UsageError extends Error {}

function globSource(glob, inBrace = false) {
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i += 1
        }
      } else source += '[^/]*'
    } else if (char === '?') source += '[^/]'
    else if (char === '{') {
      if (inBrace) throw new UsageError(`nested "{" is not supported in glob: ${glob}`)
      const close = glob.indexOf('}', i)
      if (close === -1) throw new UsageError(`unclosed "{" in glob: ${glob}`)
      const inner = glob.slice(i + 1, close)
      if (inner.includes('{')) throw new UsageError(`nested "{" is not supported in glob: ${glob}`)
      const parts = inner.split(',')
      if (parts.some(part => part.length === 0)) throw new UsageError(`empty brace alternative in glob: ${glob}`)
      source += `(?:${parts.map(part => globSource(part, true)).join('|')})`
      i = close
    } else if (char === '}') {
      throw new UsageError(`unmatched "}" in glob: ${glob}`)
    } else source += char.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  }
  return source
}

function compileGlob(glob) {
  if (typeof glob !== 'string' || glob.trim().length === 0 || isAbsolute(glob) || glob.startsWith('/') || glob.includes('\\')) {
    throw new UsageError(`glob must be a non-empty relative forward-slash pattern, got ${JSON.stringify(glob)}`)
  }
  if (glob.split('/').includes('..')) {
    throw new UsageError(`glob must stay inside --root, got ${JSON.stringify(glob)}`)
  }
  return new RegExp(`^${globSource(glob)}$`, 'u')
}

function canonicalizePath(targetPath) {
  let cur = resolve(targetPath)
  try {
    for (let depth = 0; depth < 40; depth++) {
      const tail = []
      let probe = cur
      let lstat = null
      while (true) {
        lstat = lstatSync(probe, { throwIfNoEntry: false })
        if (lstat) break
        const parent = dirname(probe)
        if (parent === probe) return cur
        tail.unshift(probe.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)))
        probe = parent
      }
      if (lstat.isSymbolicLink()) {
        const linkTarget = readlinkSync(probe)
        const realParent = realpathSync(dirname(probe))
        const resolvedTarget = resolve(realParent, linkTarget)
        cur = tail.length === 0 ? resolvedTarget : join(resolvedTarget, ...tail)
        continue
      }
      const realProbe = realpathSync(probe)
      return tail.length === 0 ? realProbe : join(realProbe, ...tail)
    }
  } catch (error) {
    if (error?.code === 'ELOOP') {
      throw new UsageError(`too many levels of symbolic links: ${targetPath}`)
    }
    throw error
  }
  throw new UsageError(`too many levels of symbolic links: ${targetPath}`)
}

function isOutsideRoot(root, filePath) {
  const rel = relative(canonicalizePath(root), canonicalizePath(filePath))
  return rel !== '' && (rel.startsWith('..') || isAbsolute(rel))
}

function parsePositiveInt(value, flag) {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new UsageError(`${flag} requires a positive integer, got ${value === undefined ? 'nothing' : value}`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`${flag} exceeds safe integer range`)
  return parsed
}

function readCliOptions(argv) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      tokens: true,
      options: {
        root: { type: 'string' },
        snapshot: { type: 'string' },
        'verify-clean': { type: 'string' },
        spec: { type: 'string' },
        retro: { type: 'string' },
        base: { type: 'string' },
        'check-snapshot': { type: 'string' },
        'require-clean': { type: 'boolean' },
        'require-negative-controls': { type: 'boolean' },
        'require-signoff': { type: 'boolean' },
        out: { type: 'string' },
        'timeout-ms': { type: 'string' },
        json: { type: 'boolean' },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    if (error?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || error?.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      const tok = /'([^']+)'/u.exec(error.message)?.[1] ?? error.message
      throw new UsageError(`unknown argument: ${tok}`)
    }
    if (error?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      if (error.message.includes('does not take an argument')) throw new UsageError(error.message)
      const flag = /Option '(--?[A-Za-z0-9-]+)(?: <[^>]+>)?'/u.exec(error.message)?.[1] ?? 'option'
      throw new UsageError(`${flag} requires a value${error.message.includes('ambiguous') ? ', not an option' : ''}`)
    }
    throw error
  }
  const options = {
    root: process.cwd(),
    mode: undefined,
    snapshot: undefined,
    verifyClean: undefined,
    spec: undefined,
    retro: undefined,
    base: undefined,
    checkSnapshot: undefined,
    requireClean: false,
    requireNegativeControls: false,
    requireSignoff: false,
    out: undefined,
    timeoutMs: 15_000,
    json: false,
    help: false,
    version: false,
  }
  const setMode = (mode) => {
    if (options.mode !== undefined) throw new UsageError(`choose one mode: got --${options.mode} and --${mode}`)
    options.mode = mode
  }
  for (const tok of parsed.tokens) {
    if (tok.kind !== 'option') throw new UsageError(`unknown argument: ${tok.value ?? '--'}`)
    if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'require-clean') options.requireClean = true
    else if (tok.name === 'require-negative-controls') options.requireNegativeControls = true
    else if (tok.name === 'require-signoff') options.requireSignoff = true
    else if (tok.name === 'json') options.json = true
    else if (tok.name === 'timeout-ms') options.timeoutMs = parsePositiveInt(tok.value, '--timeout-ms')
    else {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} requires a value, not an option: ${tok.value}`)
      if (tok.name === 'root') options.root = tok.value
      else if (tok.name === 'snapshot') {
        setMode('snapshot')
        options.snapshot = tok.value
      } else if (tok.name === 'verify-clean') {
        setMode('verify-clean')
        options.verifyClean = tok.value
      } else if (tok.name === 'spec') {
        setMode('spec')
        options.spec = tok.value
      } else if (tok.name === 'retro') {
        setMode('retro')
        options.retro = tok.value
      } else if (tok.name === 'base') options.base = tok.value
      else if (tok.name === 'check-snapshot') options.checkSnapshot = tok.value
      else if (tok.name === 'out') options.out = tok.value
    }
  }
  if (options.help || options.version) return options
  if (options.mode === undefined) throw new UsageError('choose one mode: --snapshot, --verify-clean, --spec, or --retro')
  if ((options.mode === 'snapshot' || options.mode === 'verify-clean') && (options.base !== undefined || options.checkSnapshot !== undefined || options.requireClean || options.requireNegativeControls || options.requireSignoff || options.out !== undefined)) {
    throw new UsageError('verification flags apply only with --spec or --retro')
  }
  if (options.mode === 'retro' && (options.base !== undefined || options.requireNegativeControls || options.requireSignoff)) {
    throw new UsageError('--base, --require-negative-controls, and --require-signoff apply only with --spec')
  }
  return options
}

function isGitWorkTree(root) {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() === 'true'
  } catch {
    return false
  }
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new UsageError(`git ${args.join(' ')} failed: ${(error.stderr ?? error.message).trim()}`)
  }
}

function resolveChangedFiles(root, baseRef) {
  if (baseRef.startsWith('-')) throw new UsageError(`--base must name a commit, not an option: ${baseRef}`)
  if (!isGitWorkTree(root)) throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
  let oid
  try {
    oid = execFileSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${baseRef}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    throw new UsageError(`--base ${baseRef} does not name a commit`)
  }
  const mergeBase = git(root, ['merge-base', oid, 'HEAD']).trim()
  const rawStatus = git(root, ['diff', '--name-status', '--no-renames', '--relative', '-z', mergeBase]).split('\0')
  const allChanged = new Set()
  const presentChanged = new Set()
  for (let i = 0; i < rawStatus.length - 1; i += 2) {
    const status = rawStatus[i]
    const filePath = rawStatus[i + 1]
    if (!status || !filePath) continue
    allChanged.add(filePath)
    if (status !== 'D' && lstatSync(join(root, filePath), { throwIfNoEntry: false }) !== undefined) {
      presentChanged.add(filePath)
    }
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  for (const filePath of untracked) {
    if (lstatSync(join(root, filePath), { throwIfNoEntry: false }) === undefined) continue
    allChanged.add(filePath)
    presentChanged.add(filePath)
  }
  return { all: [...allChanged].sort(), present: [...presentChanged].sort() }
}

function captureState(root) {
  const inGit = isGitWorkTree(root)
  const files = {}
  let paths
  if (inGit) {
    paths = [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean))].sort()
  } else {
    paths = []
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile() || entry.isSymbolicLink()) paths.push(relative(root, full).split(sep).join('/'))
      }
    }
    walk(root)
    paths.sort()
  }
  for (const relPath of paths) {
    const abs = join(root, relPath)
    const stat = lstatSync(abs, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) {
      files[relPath] = `symlink:${createHash('sha256').update(readlinkSync(abs)).digest('hex')}`
    } else if (stat?.isFile()) {
      files[relPath] = createHash('sha256').update(readFileSync(abs)).digest('hex')
    }
  }
  const gitStatus = inGit ? git(root, ['status', '--porcelain=v1', '-z']) : null
  return { root: canonicalizePath(root), files, gitStatus }
}

function diffStates(before, after) {
  const added = []
  const removed = []
  const modified = []
  const all = new Set([...Object.keys(before.files), ...Object.keys(after.files)])
  for (const path of [...all].sort()) {
    if (!(path in before.files)) added.push(path)
    else if (!(path in after.files)) removed.push(path)
    else if (before.files[path] !== after.files[path]) modified.push(path)
  }
  const statusChanged = before.gitStatus !== after.gitStatus
  return { clean: added.length === 0 && removed.length === 0 && modified.length === 0 && !statusChanged, added, removed, modified, statusChanged }
}

function readJson(filePath, what) {
  const full = resolve(filePath)
  if (!existsSync(full)) throw new UsageError(`${what} not found: ${filePath}`)
  try {
    return JSON.parse(readFileSync(full, 'utf8'))
  } catch (error) {
    throw new UsageError(`cannot parse ${what} ${filePath}: ${error.message}`)
  }
}

function loadSnapshot(filePath) {
  const parsed = readJson(filePath, 'snapshot')
  if (typeof parsed !== 'object' || parsed === null || typeof parsed.files !== 'object' || parsed.files === null || Array.isArray(parsed.files)) {
    throw new UsageError(`invalid snapshot schema: ${filePath}`)
  }
  return parsed
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function compileMatcher(spec, field) {
  if (spec === undefined) return null
  if (!isNonEmptyString(spec)) throw new UsageError(`${field} must be a non-empty string`)
  const regexMatch = /^\/(.+)\/([dgimsuvy]*)$/u.exec(spec)
  if (regexMatch) {
    try {
      return { type: 'regex', raw: spec, regex: new RegExp(regexMatch[1], regexMatch[2]) }
    } catch (error) {
      throw new UsageError(`${field} has invalid regex ${spec}: ${error.message}`)
    }
  }
  return { type: 'substring', raw: spec }
}

function matchesOutput(matcher, text) {
  if (!matcher) return true
  if (matcher.type === 'regex') return matcher.regex.test(text)
  return text.includes(matcher.raw)
}

let cachedPosixShell = undefined

function resolvePosixShell() {
  if (cachedPosixShell !== undefined) return cachedPosixShell
  const candidates = ['/bin/bash', 'bash', '/usr/bin/bash', '/bin/zsh', 'zsh', '/bin/sh']
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-e', '-o', 'pipefail', '-c', ':'], { stdio: 'ignore', timeout: 5000 })
    if (!probe.error && probe.status === 0) {
      cachedPosixShell = candidate
      return candidate
    }
  }
  throw new UsageError('no pipefail-capable POSIX shell (bash/zsh) found')
}

function runShell(command, root, tempDir, timeoutMs) {
  const env = { ...process.env, TMPDIR: tempDir, TMP: tempDir, TEMP: tempDir }
  const isWin = process.platform === 'win32'
  const cmd = isWin ? (process.env.COMSPEC || 'cmd.exe') : resolvePosixShell()
  const args = isWin ? ['/d', '/s', '/c', command] : ['-e', '-o', 'pipefail', '-c', command]
  const res = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 })
  const combined = `${res.stdout ?? ''}${res.stderr ?? ''}`
  const timedOut = res.error?.code === 'ETIMEDOUT'
  return {
    exitCode: res.status,
    signal: res.signal ?? null,
    timedOut,
    error: res.error ? res.error.message : null,
    fullOutput: combined,
    output: combined.slice(0, 4000),
  }
}

function validateSpec(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new UsageError('spec must be a JSON object')
  }
  if (!Array.isArray(raw.criteria) || raw.criteria.length === 0) {
    throw new UsageError('spec.criteria must be a non-empty array')
  }
  const seenIds = new Set()
  const criteria = raw.criteria.map((item, idx) => {
    const label = `criteria[${idx}]`
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new UsageError(`${label} must be an object`)
    if (!isNonEmptyString(item.id)) throw new UsageError(`${label}.id must be a non-empty string`)
    if (seenIds.has(item.id)) throw new UsageError(`${label}.id duplicates "${item.id}"`)
    seenIds.add(item.id)
    if (!isNonEmptyString(item.requirement)) throw new UsageError(`${label}.requirement must be a non-empty string`)
    const kind = item.kind ?? 'executed'
    if (kind !== 'executed' && kind !== 'manual_gate') {
      throw new UsageError(`${label}.kind must be "executed" or "manual_gate", got ${JSON.stringify(kind)}`)
    }
    if (kind === 'executed') {
      if (!isNonEmptyString(item.command)) throw new UsageError(`${label}.command must be a non-empty string`)
      const expectExit = item.expectExit ?? 0
      if (!Number.isInteger(expectExit) || expectExit < 0) throw new UsageError(`${label}.expectExit must be a non-negative integer`)
      const negativeCommand = item.negativeCommand
      if (negativeCommand !== undefined && !isNonEmptyString(negativeCommand)) {
        throw new UsageError(`${label}.negativeCommand must be a non-empty string`)
      }
      const requireNegative = item.requireNegative ?? false
      if (typeof requireNegative !== 'boolean') throw new UsageError(`${label}.requireNegative must be a boolean`)
      const coupled = item.coupled ?? []
      if (!Array.isArray(coupled)) throw new UsageError(`${label}.coupled must be an array of globs`)
      const coupledCompiled = coupled.map(g => ({ pattern: g, regex: compileGlob(g) }))
      return {
        id: item.id,
        requirement: item.requirement,
        kind,
        command: item.command,
        expectExit,
        expectOutput: compileMatcher(item.expectOutput, `${label}.expectOutput`),
        notOutput: compileMatcher(item.notOutput, `${label}.notOutput`),
        negativeCommand,
        requireNegative,
        coupled: coupledCompiled,
      }
    }
    if (!isNonEmptyString(item.inspector)) throw new UsageError(`${label}.inspector must be a non-empty string`)
    if ((item.signedOffBy !== undefined) !== (item.evidence !== undefined)) {
      throw new UsageError(`${label}: signedOffBy and evidence must both be provided together`)
    }
    const hasSignoff = isNonEmptyString(item.signedOffBy) && isNonEmptyString(item.evidence)
    const hasPending = isNonEmptyString(item.pendingReason)
    if ((item.signedOffBy !== undefined && !isNonEmptyString(item.signedOffBy)) || (item.evidence !== undefined && !isNonEmptyString(item.evidence))) {
      throw new UsageError(`${label}: signedOffBy and evidence must be non-empty strings when provided`)
    }
    if (!hasSignoff && !hasPending) {
      throw new UsageError(`${label}: manual_gate requires either (signedOffBy + evidence) or pendingReason`)
    }
    return {
      id: item.id,
      requirement: item.requirement,
      kind,
      inspector: item.inspector,
      signedOffBy: item.signedOffBy ?? null,
      evidence: item.evidence ?? null,
      pendingReason: item.pendingReason ?? null,
      signedOff: hasSignoff,
    }
  })

  const coupledRaw = raw.coupled ?? []
  if (!Array.isArray(coupledRaw)) throw new UsageError('spec.coupled must be an array')
  const coupledRules = coupledRaw.map((rule, idx) => {
    const label = `coupled[${idx}]`
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) throw new UsageError(`${label} must be an object`)
    if (!Array.isArray(rule.require) || rule.require.length === 0) throw new UsageError(`${label}.require must be a non-empty array of globs`)
    const when = rule.when ?? null
    if (when !== null && (!Array.isArray(when) || when.length === 0)) throw new UsageError(`${label}.when must be a non-empty array of globs`)
    return {
      when: when ? when.map(g => ({ pattern: g, regex: compileGlob(g) })) : null,
      require: rule.require.map(g => ({ pattern: g, regex: compileGlob(g) })),
      reason: isNonEmptyString(rule.reason) ? rule.reason : null,
    }
  })

  const regRaw = raw.regressionSuite ?? []
  if (!Array.isArray(regRaw)) throw new UsageError('spec.regressionSuite must be an array')
  const regIds = new Set()
  const regressionSuite = regRaw.map((item, idx) => {
    const label = `regressionSuite[${idx}]`
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new UsageError(`${label} must be an object`)
    if (!isNonEmptyString(item.id)) throw new UsageError(`${label}.id must be a non-empty string`)
    if (regIds.has(item.id)) throw new UsageError(`${label}.id duplicates "${item.id}"`)
    regIds.add(item.id)
    if (!isNonEmptyString(item.command)) throw new UsageError(`${label}.command must be a non-empty string`)
    const expectExit = item.expectExit ?? 0
    if (!Number.isInteger(expectExit) || expectExit < 0) throw new UsageError(`${label}.expectExit must be a non-negative integer`)
    if (item.round !== undefined && (!Number.isInteger(item.round) || item.round < 1)) {
      throw new UsageError(`${label}.round must be a positive integer`)
    }
    return {
      id: item.id,
      round: item.round ?? null,
      description: isNonEmptyString(item.description) ? item.description : null,
      command: item.command,
      expectExit,
      expectOutput: compileMatcher(item.expectOutput, `${label}.expectOutput`),
      notOutput: compileMatcher(item.notOutput, `${label}.notOutput`),
    }
  })

  return { criteria, coupledRules, regressionSuite }
}

function validateRetro(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new UsageError('retro must be a JSON object')
  }
  if (!isNonEmptyString(raw.scope)) throw new UsageError('retro.scope must be a non-empty string')
  if (!Number.isSafeInteger(raw.sessionsTotal) || raw.sessionsTotal <= 0) {
    throw new UsageError('retro.sessionsTotal must be a positive integer')
  }
  if (!Number.isSafeInteger(raw.sessionsReviewed) || raw.sessionsReviewed < 0) {
    throw new UsageError('retro.sessionsReviewed must be a non-negative integer')
  }
  if (raw.sessionsReviewed > raw.sessionsTotal) {
    throw new UsageError(`retro.sessionsReviewed (${raw.sessionsReviewed}) cannot exceed retro.sessionsTotal (${raw.sessionsTotal})`)
  }
  if (!Array.isArray(raw.blockers)) throw new UsageError('retro.blockers must be an array')
  const seenIds = new Set()
  const blockers = raw.blockers.map((item, idx) => {
    const label = `blockers[${idx}]`
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new UsageError(`${label} must be an object`)
    if (!isNonEmptyString(item.id)) throw new UsageError(`${label}.id must be a non-empty string`)
    if (seenIds.has(item.id)) throw new UsageError(`${label}.id duplicates "${item.id}"`)
    seenIds.add(item.id)
    if (!VALID_CATEGORIES.has(item.category)) {
      throw new UsageError(`${label}.category must be one of ${[...VALID_CATEGORIES].join(', ')}`)
    }
    if (!VALID_SEVERITIES.has(item.severity)) {
      throw new UsageError(`${label}.severity must be P0, P1, or P2`)
    }
    if (!Number.isSafeInteger(item.occurrences) || item.occurrences <= 0) {
      throw new UsageError(`${label}.occurrences must be a positive integer`)
    }
    const reworkRounds = item.reworkRounds ?? 0
    if (!Number.isSafeInteger(reworkRounds) || reworkRounds < 0) {
      throw new UsageError(`${label}.reworkRounds must be a non-negative integer`)
    }
    if (!isNonEmptyString(item.rootCause)) throw new UsageError(`${label}.rootCause must be a non-empty string`)
    if (!Array.isArray(item.evidence) || item.evidence.length === 0 || item.evidence.some(ev => !isNonEmptyString(ev))) {
      throw new UsageError(`${label}.evidence must be a non-empty array of non-empty strings`)
    }
    if (item.guardCommand !== undefined && !isNonEmptyString(item.guardCommand)) {
      throw new UsageError(`${label}.guardCommand must be a non-empty string`)
    }
    if (item.guardNegativeCommand !== undefined && !isNonEmptyString(item.guardNegativeCommand)) {
      throw new UsageError(`${label}.guardNegativeCommand must be a non-empty string`)
    }
    if (item.guardNegativeCommand !== undefined && item.guardCommand === undefined) {
      throw new UsageError(`${label}.guardNegativeCommand requires guardCommand`)
    }
    if ((item.waivedBy !== undefined) !== (item.trackingRef !== undefined)) {
      throw new UsageError(`${label}: waivedBy and trackingRef must both be provided together`)
    }
    const hasWaiver = isNonEmptyString(item.waivedBy) && isNonEmptyString(item.trackingRef)
    if ((item.waivedBy !== undefined && !isNonEmptyString(item.waivedBy)) || (item.trackingRef !== undefined && !isNonEmptyString(item.trackingRef))) {
      throw new UsageError(`${label}: waivedBy and trackingRef must be non-empty strings when provided`)
    }
    return {
      id: item.id,
      category: item.category,
      severity: item.severity,
      occurrences: item.occurrences,
      reworkRounds,
      rootCause: item.rootCause,
      evidence: item.evidence,
      guardCommand: item.guardCommand ?? null,
      guardNegativeCommand: item.guardNegativeCommand ?? null,
      waivedBy: item.waivedBy ?? null,
      trackingRef: item.trackingRef ?? null,
      waived: hasWaiver,
    }
  })
  return { scope: raw.scope, sessionsTotal: raw.sessionsTotal, sessionsReviewed: raw.sessionsReviewed, blockers }
}

function writeOutIfRequested(options, root, payload) {
  if (options.out === undefined) return
  if (!isOutsideRoot(root, options.out)) {
    throw new UsageError(`--out file must be outside --root: ${options.out}`)
  }
  writeFileSync(resolve(options.out), `${JSON.stringify(payload, null, 2)}\n`)
}

function printDrift(prefix, drift) {
  console.error(`${prefix}: worktree changed since snapshot:`)
  for (const p of drift.added) console.error(`  added: ${p}`)
  for (const p of drift.removed) console.error(`  removed: ${p}`)
  for (const p of drift.modified) console.error(`  modified: ${p}`)
  if (drift.statusChanged && drift.added.length === 0 && drift.removed.length === 0 && drift.modified.length === 0) {
    console.error('  git status changed')
  }
}

function main() {
  const options = readCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`verify-acceptance (acceptance-gate) ${VERSION}`)
    return 0
  }
  const root = canonicalizePath(options.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`root is not a directory: ${options.root}`)

  if (options.mode === 'snapshot') {
    const outPath = resolve(options.snapshot)
    if (!isOutsideRoot(root, outPath)) throw new UsageError(`--snapshot file must be outside --root: ${options.snapshot}`)
    writeFileSync(outPath, `${JSON.stringify(captureState(root), null, 2)}\n`)
    console.log(`verify-acceptance: snapshot saved to ${outPath}`)
    return 0
  }

  if (options.mode === 'verify-clean') {
    if (!isOutsideRoot(root, options.verifyClean)) {
      throw new UsageError(`--verify-clean file must be outside --root: ${options.verifyClean}`)
    }
    const before = loadSnapshot(options.verifyClean)
    const drift = diffStates(before, captureState(root))
    if (options.json) console.log(JSON.stringify({ ok: drift.clean, snapshotDrift: drift }, null, 2))
    else if (drift.clean) console.log('verify-acceptance: worktree matches snapshot.')
    else printDrift('verify-acceptance', drift)
    return drift.clean ? 0 : 1
  }

  if (options.out !== undefined && !isOutsideRoot(root, options.out)) {
    throw new UsageError(`--out file must be outside --root: ${options.out}`)
  }
  if (options.checkSnapshot !== undefined && !isOutsideRoot(root, options.checkSnapshot)) {
    throw new UsageError(`--check-snapshot file must be outside --root: ${options.checkSnapshot}`)
  }
  const checkSnap = options.checkSnapshot !== undefined ? loadSnapshot(options.checkSnapshot) : null
  const inGit = isGitWorkTree(root)
  if (options.requireClean && !inGit) throw new UsageError('--require-clean needs a Git work tree')
  const preCleanOk = !options.requireClean || git(root, ['status', '--porcelain=v1', '-z']).length === 0
  const preState = captureState(root)
  const tempDir = mkdtempSync(join(tmpdir(), 'acceptance-gate-'))

  try {
    if (options.mode === 'spec') {
      const spec = validateSpec(readJson(options.spec, 'spec'))
      if (!preCleanOk) {
        const payload = { ok: false, mode: 'spec', criteria: [], regressionSuite: [], pendingManualGates: [], warnings: [], failures: [{ id: 'worktree', reason: 'dirty_pre_state', detail: 'worktree was not clean before execution (--require-clean)' }], runtimeDrift: null, snapshotDrift: null, preCleanOk: false, postCleanOk: false }
        writeOutIfRequested(options, root, payload)
        if (options.json) console.log(JSON.stringify(payload, null, 2))
        else console.error('verify-acceptance: worktree was not clean before execution (--require-clean); aborted before running commands')
        return 1
      }
      const hasCoupled = spec.coupledRules.length > 0 || spec.criteria.some(c => c.kind === 'executed' && c.coupled.length > 0)
      const changedFiles = options.base !== undefined ? resolveChangedFiles(root, options.base) : null
      const warnings = []
      if (hasCoupled && changedFiles === null) {
        warnings.push('spec declares coupled path rules, but --base was omitted; coupled-file parity check skipped')
      }

      const failures = []
      const criterionResults = []
      const pendingManualGates = []
      const regressionResults = []
      let executedPassed = 0
      let executedTotal = 0
      let manualSigned = 0

      for (const criterion of spec.criteria) {
        if (criterion.kind === 'manual_gate') {
          if (criterion.signedOff) manualSigned++
          else {
            pendingManualGates.push({ id: criterion.id, inspector: criterion.inspector, pendingReason: criterion.pendingReason })
            if (options.requireSignoff) {
              failures.push({ id: criterion.id, reason: 'unsigned_manual_gate', detail: `awaiting sign-off by ${criterion.inspector}: ${criterion.pendingReason}` })
            }
          }
          criterionResults.push({ id: criterion.id, kind: 'manual_gate', ok: criterion.signedOff || !options.requireSignoff, passed: criterion.signedOff, signedOff: criterion.signedOff })
          continue
        }

        executedTotal++
        const run = runShell(criterion.command, root, tempDir, options.timeoutMs)
        const reasons = []
        if (run.timedOut) reasons.push(`timed out after ${options.timeoutMs}ms`)
        else if (run.error) reasons.push(run.error)
        else if (run.exitCode !== criterion.expectExit) reasons.push(`expected exit ${criterion.expectExit}, got ${run.exitCode}`)
        if (criterion.expectOutput && !matchesOutput(criterion.expectOutput, run.fullOutput)) {
          reasons.push(`output missing expected match ${criterion.expectOutput.raw}`)
        }
        if (criterion.notOutput && matchesOutput(criterion.notOutput, run.fullOutput)) {
          reasons.push(`output matched forbidden pattern ${criterion.notOutput.raw}`)
        }

        let negativeResult = null
        if (criterion.negativeCommand !== undefined) {
          const neg = runShell(criterion.negativeCommand, root, tempDir, options.timeoutMs)
          negativeResult = { exitCode: neg.exitCode, timedOut: neg.timedOut, output: neg.output }
          if (neg.timedOut) reasons.push(`negativeCommand timed out after ${options.timeoutMs}ms`)
          else if (neg.error) reasons.push(`negativeCommand error: ${neg.error}`)
          else if (neg.exitCode === 0) reasons.push('tautological_guard: negativeCommand exited 0 instead of failing')
        } else if (options.requireNegativeControls || criterion.requireNegative) {
          reasons.push('missing_negative_control: negativeCommand is required')
        }

        if (changedFiles !== null && criterion.coupled.length > 0) {
          for (const rule of criterion.coupled) {
            if (!changedFiles.present.some(f => rule.regex.test(f))) {
              reasons.push(`missing_coupled_change: expected changed file matching ${rule.pattern}`)
            }
          }
        }

        if (reasons.length === 0) executedPassed++
        for (const detail of reasons) failures.push({ id: criterion.id, reason: detail.includes(':') ? detail.split(':')[0] : 'criterion_failed', detail })
        criterionResults.push({ id: criterion.id, kind: 'executed', ok: reasons.length === 0, exitCode: run.exitCode, negative: negativeResult, failures: reasons })
      }

      if (changedFiles !== null) {
        for (const [idx, rule] of spec.coupledRules.entries()) {
          const triggered = rule.when === null || rule.when.some(w => changedFiles.all.some(f => w.regex.test(f)))
          if (!triggered) continue
          for (const req of rule.require) {
            if (!changedFiles.present.some(f => req.regex.test(f))) {
              const suffix = rule.reason ? ` (${rule.reason})` : ''
              failures.push({ id: `coupled[${idx}]`, reason: 'missing_coupled_change', detail: `expected changed file matching ${req.pattern}${suffix}` })
            }
          }
        }
      }

      let regPassed = 0
      for (const reg of spec.regressionSuite) {
        const run = runShell(reg.command, root, tempDir, options.timeoutMs)
        const reasons = []
        if (run.timedOut) reasons.push(`timed out after ${options.timeoutMs}ms`)
        else if (run.error) reasons.push(run.error)
        else if (run.exitCode !== reg.expectExit) reasons.push(`expected exit ${reg.expectExit}, got ${run.exitCode}`)
        if (reg.expectOutput && !matchesOutput(reg.expectOutput, run.fullOutput)) reasons.push(`output missing expected match ${reg.expectOutput.raw}`)
        if (reg.notOutput && matchesOutput(reg.notOutput, run.fullOutput)) reasons.push(`output matched forbidden pattern ${reg.notOutput.raw}`)
        if (reasons.length === 0) regPassed++
        for (const detail of reasons) failures.push({ id: `regression:${reg.id}`, reason: 'regression_failed', detail })
        regressionResults.push({ id: reg.id, round: reg.round, ok: reasons.length === 0, exitCode: run.exitCode, failures: reasons })
      }

      const postState = captureState(root)
      const runtimeDrift = diffStates(preState, postState)
      const snapshotDrift = checkSnap ? diffStates(checkSnap, postState) : null
      const postCleanOk = !options.requireClean || git(root, ['status', '--porcelain=v1', '-z']).length === 0
      const ok = failures.length === 0 && runtimeDrift.clean && (!snapshotDrift || snapshotDrift.clean) && preCleanOk && postCleanOk
      const payload = { ok, mode: 'spec', executedPassed, executedTotal, regressionPassed: regPassed, regressionTotal: regressionResults.length, manualSigned, manualPending: pendingManualGates.length, criteria: criterionResults, regressionSuite: regressionResults, pendingManualGates, warnings, failures, runtimeDrift, snapshotDrift, preCleanOk, postCleanOk }
      writeOutIfRequested(options, root, payload)

      if (options.json) {
        console.log(JSON.stringify(payload, null, 2))
      } else {
        const summary = `${executedPassed}/${executedTotal} executed criterion/criteria and ${regPassed}/${regressionResults.length} regression check(s) passed; manual gates: ${manualSigned} signed, ${pendingManualGates.length} pending`
        if (ok) console.log(`verify-acceptance: ${summary}.`)
        else {
          console.error(`verify-acceptance failed: ${summary}.`)
          for (const f of failures) console.error(`  [${f.id}] (${f.reason}): ${f.detail}`)
          if (!runtimeDrift.clean) printDrift('verify-acceptance (worktree mutated during execution)', runtimeDrift)
          if (snapshotDrift && !snapshotDrift.clean) printDrift('verify-acceptance (--check-snapshot)', snapshotDrift)
          if (!postCleanOk) console.error('verify-acceptance: worktree is not clean after execution (--require-clean)')
        }
        for (const gate of pendingManualGates) {
          console.error(`verify-acceptance pending [${gate.id}] (inspector=${gate.inspector}): ${gate.pendingReason}`)
        }
        for (const warn of warnings) console.error(`verify-acceptance warning: ${warn}`)
      }
      return ok ? 0 : 1
    }

    const retro = validateRetro(readJson(options.retro, 'retro'))
    if (!preCleanOk) {
      const payload = { ok: false, mode: 'retro', scope: retro.scope, sessionsTotal: retro.sessionsTotal, sessionsReviewed: retro.sessionsReviewed, blockers: [], failures: [{ id: 'worktree', reason: 'dirty_pre_state', detail: 'worktree was not clean before execution (--require-clean)' }], runtimeDrift: null, snapshotDrift: null, preCleanOk: false, postCleanOk: false }
      writeOutIfRequested(options, root, payload)
      if (options.json) console.log(JSON.stringify(payload, null, 2))
      else console.error('verify-acceptance: worktree was not clean before execution (--require-clean); aborted before running commands')
      return 1
    }
    const failures = []
    const blockerResults = []
    if (retro.sessionsReviewed !== retro.sessionsTotal) {
      failures.push({
        id: 'coverage',
        reason: 'incomplete_session_coverage',
        detail: `reviewed ${retro.sessionsReviewed} of ${retro.sessionsTotal} sessions; full coverage is required`,
      })
    }

    for (const blocker of retro.blockers) {
      const reasons = []
      const requiresGuard = blocker.severity === 'P0' || blocker.occurrences >= 2 || blocker.reworkRounds >= 3
      if (blocker.guardCommand !== null) {
        const run = runShell(blocker.guardCommand, root, tempDir, options.timeoutMs)
        if (run.timedOut) reasons.push(`guardCommand timed out after ${options.timeoutMs}ms`)
        else if (run.error) reasons.push(`guardCommand error: ${run.error}`)
        else if (run.exitCode !== 0) reasons.push(`guard_failed: guardCommand exited ${run.exitCode}`)
        if (blocker.guardNegativeCommand !== null) {
          const neg = runShell(blocker.guardNegativeCommand, root, tempDir, options.timeoutMs)
          if (neg.timedOut) reasons.push(`guardNegativeCommand timed out after ${options.timeoutMs}ms`)
          else if (neg.error) reasons.push(`guardNegativeCommand error: ${neg.error}`)
          else if (neg.exitCode === 0) reasons.push('tautological_guard: guardNegativeCommand exited 0 instead of failing')
        }
      } else if (requiresGuard && !blocker.waived) {
        reasons.push(`unclosed_blocker: ${blocker.severity} (occurrences=${blocker.occurrences}, reworkRounds=${blocker.reworkRounds}) requires guardCommand or waivedBy+trackingRef`)
      }
      for (const detail of reasons) failures.push({ id: blocker.id, reason: detail.includes(':') ? detail.split(':')[0] : 'blocker_failed', detail })
      blockerResults.push({
        id: blocker.id,
        category: blocker.category,
        severity: blocker.severity,
        requiresGuard,
        guarded: blocker.guardCommand !== null,
        waived: blocker.waived,
        ok: reasons.length === 0,
        failures: reasons,
      })
    }

    const postState = captureState(root)
    const runtimeDrift = diffStates(preState, postState)
    const snapshotDrift = checkSnap ? diffStates(checkSnap, postState) : null
    const postCleanOk = !options.requireClean || git(root, ['status', '--porcelain=v1', '-z']).length === 0
    const ok = failures.length === 0 && runtimeDrift.clean && (!snapshotDrift || snapshotDrift.clean) && preCleanOk && postCleanOk
    const payload = { ok, mode: 'retro', scope: retro.scope, sessionsTotal: retro.sessionsTotal, sessionsReviewed: retro.sessionsReviewed, blockers: blockerResults, failures, runtimeDrift, snapshotDrift, preCleanOk, postCleanOk }
    writeOutIfRequested(options, root, payload)

    if (options.json) {
      console.log(JSON.stringify(payload, null, 2))
    } else if (ok) {
      console.log(`verify-acceptance: retrospective verified (${retro.sessionsReviewed}/${retro.sessionsTotal} sessions, ${blockerResults.length} blocker(s)).`)
    } else {
      for (const f of failures) console.error(`verify-acceptance failed [${f.id}] (${f.reason}): ${f.detail}`)
      if (!runtimeDrift.clean) printDrift('verify-acceptance (worktree mutated during execution)', runtimeDrift)
      if (snapshotDrift && !snapshotDrift.clean) printDrift('verify-acceptance (--check-snapshot)', snapshotDrift)
      if (!preCleanOk) console.error('verify-acceptance: worktree was not clean before execution (--require-clean)')
      if (!postCleanOk) console.error('verify-acceptance: worktree is not clean after execution (--require-clean)')
    }
    return ok ? 0 : 1
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

try {
  process.exitCode = main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`verify-acceptance: ${error.message}`)
    process.exitCode = 2
  } else {
    throw error
  }
}
