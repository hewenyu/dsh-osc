#!/usr/bin/env node
// sustainable-engineering v2.0.0

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'

const VERSION = '2.0.0'
const PROJECT = '.github/acceptance.json'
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
         (--snapshot <out-file> | --verify-clean <snapshot-file> | --project | --spec <acceptance.json> | --retro <retro.json>)
         [--record | --preview] [--inventory <inventory.json>]
         [--base <git-ref>] [--check-snapshot <snapshot-file>] [--require-clean]
         [--require-negative-controls] [--require-signoff] [--out <report.json>]

Run reviewed, trusted commands only. TMPDIR is not a sandbox.

Options:
  --root <dir>                     Repository root (default: cwd).
  --snapshot <out-file>            Save a pre-check snapshot outside --root and exit 0.
  --verify-clean <snapshot-file>   Verify the repository still matches <snapshot-file>.
  --project                        Release gate: run committed .github/acceptance.json with --base.
  --spec <acceptance.json>         Check a task against registered requirements and regressions.
  --retro <retro.json>             Reconcile session IDs and run recorded guards.
  --inventory <inventory.json>     Independent source inventory required by --retro.
  --record                         Register --spec/--retro for review. Writes rules, runs nothing.
  --preview                        Try unregistered inputs, never grants release readiness.
  --base <git-ref>                 Compare recorded rules and coupled paths to the merge base.
  --check-snapshot <snapshot-file> Compare final state against a previous snapshot.
  --require-clean                  Require git status --porcelain empty before and after.
  --require-negative-controls      Require controls even for preview criteria.
  --require-signoff                Require signatures even in preview.
  --out <report.json>              Write verification report outside --root.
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
        project: { type: 'boolean' },
        record: { type: 'boolean' },
        preview: { type: 'boolean' },
        inventory: { type: 'string' },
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
    if (tok.name === 'project') setMode('project')
    else if (tok.name === 'record') options.record = true
    else if (tok.name === 'preview') options.preview = true
    else if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'require-clean') options.requireClean = true
    else if (tok.name === 'require-negative-controls') options.requireNegativeControls = true
    else if (tok.name === 'require-signoff') options.requireSignoff = true
    else if (tok.name === 'json') options.json = true
    else if (tok.name === 'timeout-ms') options.timeoutMs = parsePositiveInt(tok.value, '--timeout-ms')
    else {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} requires a value, not an option: ${tok.value}`)
      if (tok.name === 'inventory') options.inventory = tok.value
      else if (tok.name === 'root') options.root = tok.value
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
  if (options.mode === undefined) throw new UsageError('choose one mode: --snapshot, --verify-clean, --project, --spec, or --retro')
  if ((options.mode === 'snapshot' || options.mode === 'verify-clean') && (options.base !== undefined || options.checkSnapshot !== undefined || options.requireClean || options.requireNegativeControls || options.requireSignoff || options.out !== undefined)) {
    throw new UsageError('verification flags apply only with --project, --spec or --retro')
  }
  if ((options.mode === 'retro') !== (options.inventory !== undefined)) throw new UsageError('use --retro and --inventory together')
  if ((options.record || options.preview) && !['spec', 'retro'].includes(options.mode)) throw new UsageError('--record and --preview apply only to --spec or --retro')
  if (options.record && (options.preview || options.out || options.checkSnapshot || options.requireClean || options.requireNegativeControls || options.requireSignoff)) {
    throw new UsageError('--record only registers rules. Run verification separately')
  }
  if (options.mode === 'project') {
    if (!options.base) throw new UsageError('--project requires --base <git-ref>')
    options.requireClean = true
  }
  if (!options.preview) {
    options.requireSignoff = true
    options.requireNegativeControls = true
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

function mergeBaseFor(root, baseRef) {
  if (baseRef.startsWith('-')) throw new UsageError(`--base must name a commit, not an option: ${baseRef}`)
  if (!isGitWorkTree(root)) throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
  let oid
  try {
    oid = execFileSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${baseRef}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    throw new UsageError(`--base ${baseRef} does not name a commit`)
  }
  return git(root, ['merge-base', oid, 'HEAD']).trim()
}

function resolveChangedFiles(root, mergeBase) {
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
  if (matcher.type === 'regex') {
    matcher.regex.lastIndex = 0
    return matcher.regex.test(text)
  }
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
  const program = /^\s*((?:\.{1,2}\/|\/)[\w./-]+)(?=\s|$)/u.exec(command)?.[1]
  const missing = program && !existsSync(resolve(root, program))
  const res = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 })
  const combined = `${res.stdout ?? ''}${res.stderr ?? ''}`
  const timedOut = res.error?.code === 'ETIMEDOUT'
  return {
    exitCode: res.status,
    signal: res.signal ?? null,
    timedOut,
    error: res.error?.message ?? (missing ? `executable not found: ${program}` : null),
    fullOutput: combined,
    output: combined.slice(0, 4000),
  }
}

function validateSpec(raw, allowEmpty = false) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new UsageError('spec must be a JSON object')
  }
  if (!Array.isArray(raw.criteria) || (!allowEmpty && raw.criteria.length === 0)) {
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
      if (['signedOffBy', 'pendingReason', 'inspector'].some(field => field in item)) throw new UsageError(`${label}: manual sign-off requires kind manual_gate`)
      if (!isNonEmptyString(item.command)) throw new UsageError(`${label}.command must be a non-empty string`)
      const expectExit = item.expectExit ?? 0
      if (!Number.isInteger(expectExit) || expectExit < 0 || expectExit > 125) throw new UsageError(`${label}.expectExit must be an integer from 0 to 125`)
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
        ...negativeFields(item, label),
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
    if ('command' in item || 'negativeCommand' in item) throw new UsageError(`${label}: manual_gate cannot also execute a command`)
    if (!isNonEmptyString(item.inspector)) throw new UsageError(`${label}.inspector must be a non-empty string`)
    if ((item.signedOffBy !== undefined) !== (item.evidence !== undefined)) {
      throw new UsageError(`${label}: signedOffBy and evidence must both be provided together`)
    }
    const hasSignoff = isNonEmptyString(item.signedOffBy) && isNonEmptyString(item.evidence)
    const hasPending = isNonEmptyString(item.pendingReason)
    if ((item.signedOffBy !== undefined && !isNonEmptyString(item.signedOffBy)) || (item.evidence !== undefined && !isNonEmptyString(item.evidence))) {
      throw new UsageError(`${label}: signedOffBy and evidence must be non-empty strings when provided`)
    }
    if (item.pendingReason !== undefined && !hasPending) throw new UsageError(`${label}.pendingReason must be a non-empty string`)
    if (hasSignoff === hasPending) {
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
      command: rule.command,
      expectOutput: compileMatcher(rule.expectOutput, `${label}.expectOutput`),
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
    if (!Number.isInteger(expectExit) || expectExit < 0 || expectExit > 125) throw new UsageError(`${label}.expectExit must be an integer from 0 to 125`)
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
  validateBlockers(raw.blockers)
}

function validateBlockers(items) {
  if (!Array.isArray(items)) throw new UsageError('retro.blockers must be an array')
  const seenIds = new Set()
  return items.map((item, idx) => {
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
    if (new Set(item.evidence).size !== item.evidence.length) throw new UsageError(`${label}.evidence contains duplicates`)
    if (item.guardCommand !== undefined && !isNonEmptyString(item.guardCommand)) {
      throw new UsageError(`${label}.guardCommand must be a non-empty string`)
    }
    if (item.guardNegativeCommand !== undefined && !isNonEmptyString(item.guardNegativeCommand)) {
      throw new UsageError(`${label}.guardNegativeCommand must be a non-empty string`)
    }
    if (item.guardCommand !== undefined && item.waivedBy !== undefined) throw new UsageError(`${label} cannot be both guarded and waived`)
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
      ...negativeFields(item, label, 'guardNegative'),
      guardExpectOutput: compileMatcher(item.guardExpectOutput, `${label}.guardExpectOutput`),
      guardCommand: item.guardCommand ?? null,
      guardNegativeCommand: item.guardNegativeCommand ?? null,
      waivedBy: item.waivedBy ?? null,
      trackingRef: item.trackingRef ?? null,
      waived: hasWaiver,
    }
  })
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

function negativeFields(item, label, prefix = 'negative') {
  const negativeExit = item[prefix + 'ExpectExit']
  if (negativeExit !== undefined && (!Number.isInteger(negativeExit) || negativeExit < 1 || negativeExit > 125)) {
    throw new UsageError(`${label}.${prefix}ExpectExit must be an exit code from 1 to 125`)
  }
  const negativeOutput = compileMatcher(item[prefix + 'ExpectOutput'], `${label}.${prefix}ExpectOutput`)
  if (negativeOutput && matchesOutput(negativeOutput, '')) throw new UsageError(`${label} negative output must identify the failure`)
  if ((negativeExit !== undefined || negativeOutput) && !item[prefix + 'Command']) throw new UsageError(`${label} needs ${prefix}Command`)
  return { negativeExit, negativeOutput }
}

function checkCoverage(raw, inventory, failures) {
  const fail = detail => failures.push({ id: 'coverage', reason: 'incomplete_session_coverage', detail })
  if (inventory?.scope !== raw.scope || !Array.isArray(inventory.sources) || !inventory.sources.length) {
    throw new UsageError('inventory needs a matching scope and non-empty sources')
  }
  const sources = new Set()
  const expected = new Set()
  for (const source of inventory.sources) {
    if (!isNonEmptyString(source?.id) || sources.has(source.id) || !Array.isArray(source.sessions)) {
      throw new UsageError('each inventory source needs a unique id and sessions')
    }
    sources.add(source.id)
    if (source.status !== 'complete') fail(`source ${source.id} was not completely read`)
    const native = new Set()
    for (const row of source.sessions) {
      if (!isNonEmptyString(row?.id) || !isNonEmptyString(row.canonicalId) || native.has(row.id)) {
        throw new UsageError(`invalid or duplicate session in ${source.id}`)
      }
      native.add(row.id)
      expected.add(row.canonicalId)
    }
  }
  const reviewed = new Set()
  if (!Array.isArray(raw.reviewed)) throw new UsageError('retro.reviewed must list each session id and its evidence')
  for (const row of raw.reviewed) {
    if (!isNonEmptyString(row?.id) || !isNonEmptyString(row.evidence)) throw new UsageError('each reviewed session requires id and evidence')
    if (reviewed.has(row.id)) fail(`duplicate review: ${row.id}`)
    if (!expected.has(row.id)) fail(`unknown session: ${row.id}`)
    reviewed.add(row.id)
  }
  for (const id of expected) if (!reviewed.has(id)) fail(`missing session: ${id}`)
  for (const blocker of raw.blockers) {
    for (const ref of blocker.evidence) {
      if (ref.startsWith('session:') && !reviewed.has(ref.slice(8))) fail(`${blocker.id} cites unreviewed ${ref}`)
    }
  }
  if (raw.sessionsTotal !== expected.size || raw.sessionsReviewed !== reviewed.size || raw.sessionsReviewed !== raw.sessionsTotal) {
    fail(`reported ${raw.sessionsReviewed}/${raw.sessionsTotal}, unique reviewed/inventory ${reviewed.size}/${expected.size}`)
  }
  return { sourceCount: sources.size, expected: expected.size, reviewed: reviewed.size, matched: failures.length === 0 }
}

function emptyProject() {
  return { version: 1, criteria: [], regressionSuite: [], coupled: [], blockers: [] }
}

function validateProject(raw) {
  if (raw?.version !== 1 || !['criteria', 'regressionSuite', 'coupled', 'blockers'].every(key => Array.isArray(raw[key]))) {
    throw new UsageError(`${PROJECT} needs version 1 and arrays criteria, regressionSuite, coupled and blockers`)
  }
  const spec = validateSpec(raw, true)
  const blockers = validateBlockers(raw.blockers)
  for (const c of spec.criteria) {
    if (c.kind === 'manual_gate') continue
    if (!c.expectOutput || !c.negativeCommand || !c.negativeExit || !c.negativeOutput) {
      throw new UsageError(`${c.id}: recorded criteria need expectOutput and a negative command, exit and output`)
    }
    if (c.coupled.length) throw new UsageError(`${c.id}: use top-level conditional coupled rules for persistent checks`)
  }
  for (const reg of spec.regressionSuite) {
    if (!reg.expectOutput) throw new UsageError(`${reg.id}: recorded regressions need expectOutput`)
  }
  for (const rule of spec.coupledRules) {
    if (!rule.when || !isNonEmptyString(rule.command) || !rule.expectOutput) throw new UsageError('recorded coupled rules need when, command and expectOutput')
  }
  for (const b of blockers) {
    if (b.guardCommand && (!b.guardExpectOutput || !b.guardNegativeCommand || !b.negativeExit || !b.negativeOutput)) {
      throw new UsageError(`${b.id}: recorded guards need guardExpectOutput and a negative command, exit and output`)
    }
  }
}

function preserves(key, prior, next) {
  if (isDeepStrictEqual(prior, next)) return true
  if (!next) return false
  if (key === 'criteria' && prior.kind === 'manual_gate' && prior.pendingReason && next.signedOffBy && next.evidence) {
    const { pendingReason, ...previous } = prior
    const { signedOffBy, evidence, ...current } = next
    return isDeepStrictEqual(previous, current)
  }
  if (key !== 'blockers') return false
  const { occurrences, severity, reworkRounds, evidence, ...frozen } = prior
  if (next.guardCommand) {
    delete frozen.waivedBy
    delete frozen.trackingRef
  }
  return next.occurrences >= occurrences && next.severity <= severity && (next.reworkRounds ?? 0) >= (reworkRounds ?? 0)
    && evidence.every(ref => next.evidence.includes(ref))
    && Object.entries(frozen).every(([field, value]) => isDeepStrictEqual(value, next[field]))
}

function relocateTools(root, ref, prior) {
  const moves = new Map()
  const changes = git(root, ['diff', '--find-renames=85%', '--diff-filter=R', '--name-status', '-z', ref, 'HEAD']).split('\0')
  for (let index = 0; index < changes.length - 1; index += 3) {
    const from = changes[index + 1]
    const to = changes[index + 2]
    if (from.split('/').at(-1) !== to.split('/').at(-1) || !/^[\w./-]+$/u.test(to)) continue
    moves.set(from, to)
  }
  if (!moves.size) return prior
  for (const rule of [...prior.criteria, ...prior.regressionSuite, ...prior.blockers, ...prior.coupled]) {
    for (const key of ['command', 'negativeCommand', 'guardCommand', 'guardNegativeCommand']) {
      if (typeof rule[key] !== 'string') continue
      rule[key] = rule[key].replace(/\bnode ([\w./-]+)(?=\s|$)/gu, (match, file) => moves.has(file) ? `node ${moves.get(file)}` : match)
    }
  }
  for (const rule of prior.coupled) {
    rule.when = rule.when.flatMap(pattern => {
      if (moves.has(pattern)) return [moves.get(pattern)]
      const directory = /^([\w./-]+\/)\*\.\w+$/u.exec(pattern)?.[1]
      if (!directory || git(root, ['ls-tree', 'HEAD', '--', directory])) return [pattern]
      const matches = compileGlob(pattern)
      const paths = git(root, ['ls-tree', '-r', '--name-only', '-z', ref, '--', directory]).split('\0').filter(file => matches.test(file))
      return paths.length && paths.every(file => moves.has(file)) ? paths.map(file => moves.get(file)) : [pattern]
    })
  }
  return prior
}

function compareRules(prior, current, origin, failures) {
  for (const key of ['criteria', 'regressionSuite', 'blockers']) {
    const byId = new Map(current[key].map(item => [item.id, item]))
    for (const item of prior[key]) {
      if (!preserves(key, item, byId.get(item.id))) {
        failures.push({ id: item.id, reason: 'frozen_rule_changed', detail: `${key} removed or changed since ${origin}` })
      }
    }
  }
  for (const rule of prior.coupled) {
    if (!current.coupled.some(item => isDeepStrictEqual(item, rule))) {
      failures.push({ id: 'coupled', reason: 'frozen_rule_changed', detail: `coupled rule removed or changed since ${origin}` })
    }
  }
}

function loadProject(root, base, inGit, failures, requireCommitted) {
  const path = join(root, PROJECT)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || canonicalizePath(path) !== path)) throw new UsageError(`${PROJECT} must be a regular file inside the repository`)
  const current = stat ? readJson(path, PROJECT) : emptyProject()
  validateProject(current)
  if (inGit) {
    const prefix = git(root, ['rev-parse', '--show-prefix']).trimEnd()
    if (prefix && (stat || git(root, ['ls-tree', '--full-tree', 'HEAD', '--', PROJECT]).trim())) {
      throw new UsageError('use the repository root for project checks')
    }
    if (requireCommitted && !git(root, ['ls-tree', 'HEAD', '--', PROJECT]).trim()) {
      failures.push({ id: PROJECT, reason: 'uncommitted_project', detail: 'commit the reviewed project file before release' })
    }
    const refs = new Set(['HEAD'])
    for (const change of git(root, ['rev-list', '-2', 'HEAD', '--', PROJECT]).trim().split('\n')) {
      if (change) refs.add(change)
    }
    if (base) {
      refs.add(base)
      const revisions = git(root, ['rev-list', `${base}..HEAD`, '--', PROJECT]).trim().split('\n').filter(Boolean)
      for (const rev of revisions) refs.add(rev)
    }
    const seen = new Set()
    for (const ref of refs) {
      const blob = git(root, ['ls-tree', ref, '--', PROJECT]).split('\t')[0]
      if (!blob || seen.has(blob)) continue
      seen.add(blob)
      let prior
      try {
        prior = JSON.parse(git(root, ['show', `${ref}:${prefix}${PROJECT}`]))
      } catch {
        throw new UsageError(`cannot read ${PROJECT} at ${ref}`)
      }
      validateProject(prior)
      const conflicts = []
      compareRules(prior, current, ref, conflicts)
      if (conflicts.length) compareRules(relocateTools(root, ref, prior), current, ref, failures)
      if (!stat) failures.push({ id: PROJECT, reason: 'missing_project', detail: `deleted since ${ref}` })
    }
  }
  return current
}

function accumulateBlocker(prior, item) {
  const evidence = [...new Set([...prior.evidence, ...item.evidence])]
  const newSession = item.evidence.some(ref => ref.startsWith('session:') && !prior.evidence.includes(ref))
  const independent = item.evidence.every(ref => !prior.evidence.includes(ref))
  const occurrences = independent ? prior.occurrences + item.occurrences
    : Math.max(prior.occurrences + Number(newSession), item.occurrences)
  const merged = {
    ...prior, ...item, evidence, occurrences,
    severity: prior.severity < item.severity ? prior.severity : item.severity,
    ...(item.reworkRounds !== undefined && { reworkRounds: Math.max(prior.reworkRounds ?? 0, item.reworkRounds) }),
  }
  if (item.guardCommand) {
    delete merged.waivedBy
    delete merged.trackingRef
  }
  return merged
}

function combine(project, input, failures) {
  const result = { version: 1 }
  for (const key of ['criteria', 'regressionSuite', 'blockers']) {
    const byId = new Map(project[key].map(item => [item.id, item]))
    for (const item of input[key] ?? []) {
      const prior = byId.get(item.id)
      byId.set(item.id, key === 'blockers' && prior ? accumulateBlocker(prior, item) : item)
    }
    result[key] = [...byId.values()]
  }
  result.coupled = [...project.coupled]
  for (const rule of input.coupled ?? []) {
    if (!result.coupled.some(r => isDeepStrictEqual(r, rule))) result.coupled.push(rule)
  }
  compareRules(project, result, PROJECT, failures)
  return result
}

function saveProject(root, current, next) {
  validateProject(next)
  const path = join(root, PROJECT)
  const dir = dirname(path)
  if (canonicalizePath(dir) !== dir) throw new UsageError(`${dir} must not be a symlink`)
  mkdirSync(dir, { recursive: true })
  const lock = path + '.lock'
  try {
    writeFileSync(lock, JSON.stringify(next, null, 2) + '\n', { flag: 'wx' })
  } catch (error) {
    throw new UsageError(`cannot lock ${PROJECT}: ${error.message}`)
  }
  try {
    const disk = existsSync(path) ? readJson(path, PROJECT) : emptyProject()
    if (!isDeepStrictEqual(disk, current)) throw new UsageError(`${PROJECT} changed during registration. Retry with the latest rules`)
    renameSync(lock, path)
  } finally {
    rmSync(lock, { force: true })
  }
}
function checkCommand(run, check, timeout) {
  const errors = []
  if (run.timedOut) errors.push(`timed out after ${timeout}ms`)
  else if (run.error) errors.push(run.error)
  else if (run.signal) errors.push(`terminated by ${run.signal}`)
  else if (run.exitCode !== (check.expectExit ?? 0)) errors.push(`expected exit ${check.expectExit ?? 0}, got ${run.exitCode}`)
  if (check.expectOutput && !matchesOutput(check.expectOutput, run.fullOutput)) errors.push(`output missing expected match ${check.expectOutput.raw}`)
  if (check.notOutput && matchesOutput(check.notOutput, run.fullOutput)) errors.push(`output matched forbidden pattern ${check.notOutput.raw}`)
  return errors
}

function checkNegative(execute, command, check, required, errors) {
  if (!command) {
    if (required) errors.push('missing_negative_control: negativeCommand is required')
    return null
  }
  const run = execute(command)
  if (run.timedOut || run.error || run.signal || run.exitCode === null || run.exitCode >= 126) {
    errors.push(`negative_execution_failed: ${run.error ?? run.signal ?? run.exitCode}`)
  } else if (run.exitCode === 0) {
    errors.push('tautological_guard: negativeCommand exited 0 instead of failing')
  } else if (!check.negativeExit || !check.negativeOutput) {
    errors.push('missing_negative_proof: declare the expected negative exit and diagnostic')
  } else if (run.exitCode !== check.negativeExit || !matchesOutput(check.negativeOutput, run.fullOutput)) {
    errors.push(`wrong_negative_failure: expected exit ${check.negativeExit} and ${check.negativeOutput.raw}, got ${run.exitCode}`)
  }
  return { exitCode: run.exitCode, timedOut: run.timedOut, signal: run.signal, output: run.output }
}

function checkGuards(blockers, execute, timeout, failures) {
  return blockers.map(b => {
    const requiresGuard = b.severity === 'P0' || b.occurrences >= 2 || b.reworkRounds >= 3
    const errors = []
    let negative = null
    if (b.guardCommand) {
      const run = execute(b.guardCommand)
      if (!b.guardExpectOutput) errors.push('guard_failed: guardExpectOutput is required')
      for (const error of checkCommand(run, { expectOutput: b.guardExpectOutput }, timeout)) errors.push('guard_failed: ' + error)
      negative = checkNegative(execute, b.guardNegativeCommand, b, true, errors)
    } else if (requiresGuard && !b.waived) {
      errors.push(`unclosed_blocker: ${b.severity} requires guardCommand or waivedBy+trackingRef`)
    }
    for (const detail of errors) failures.push({ id: b.id, reason: detail.split(':')[0], detail })
    return { id: b.id, category: b.category, severity: b.severity, requiresGuard, guarded: !!b.guardCommand && !errors.length,
      negative, waived: b.waived, waivedBy: b.waivedBy, trackingRef: b.trackingRef, ok: !errors.length, failures: errors }
  })
}

function checkSpec(spec, options, changed, execute, failures) {
  const pendingManualGates = []
  const criteria = []
  const regressionSuite = []
  let manualSigned = 0
  let executedTotal = 0
  let executedPassed = 0
  if (changed === null && (spec.coupledRules.length || spec.criteria.some(c => c.coupled?.length))) {
    failures.push({ id: 'coupled', reason: 'missing_base', detail: '--base was omitted for coupled rules' })
  }
  for (const c of spec.criteria) {
    if (c.kind === 'manual_gate') {
      if (c.signedOff) manualSigned++
      else {
        pendingManualGates.push({ id: c.id, inspector: c.inspector, pendingReason: c.pendingReason })
        if (options.requireSignoff) failures.push({ id: c.id, reason: 'unsigned_manual_gate', detail: `awaiting sign-off by ${c.inspector}: ${c.pendingReason}` })
      }
      criteria.push({ id: c.id, kind: c.kind, ok: c.signedOff || !options.requireSignoff, passed: c.signedOff, signedOff: c.signedOff })
      continue
    }
    executedTotal++
    const run = execute(c.command)
    const reasons = checkCommand(run, c, options.timeoutMs)
    const negative = checkNegative(execute, c.negativeCommand, c, options.requireNegativeControls || c.requireNegative, reasons)
    for (const rule of c.coupled) {
      if (changed && !changed.present.some(f => rule.regex.test(f))) reasons.push(`missing_coupled_change: expected changed file matching ${rule.pattern}`)
    }
    if (!reasons.length) executedPassed++
    for (const detail of reasons) failures.push({ id: c.id, reason: detail.includes(':') ? detail.split(':')[0] : 'criterion_failed', detail })
    criteria.push({ id: c.id, kind: 'executed', ok: !reasons.length, exitCode: run.exitCode, negative, failures: reasons })
  }
  if (changed) {
    for (const [idx, rule] of spec.coupledRules.entries()) {
      if (rule.when && !rule.when.some(w => changed.all.some(f => w.regex.test(f)))) continue
      const id = `coupled[${idx}]`
      for (const req of rule.require) {
        if (!changed.present.some(f => req.regex.test(f))) {
          failures.push({ id, reason: 'missing_coupled_change', detail: `expected changed file matching ${req.pattern}${rule.reason ? ' (' + rule.reason + ')' : ''}` })
        }
      }
      if (!isNonEmptyString(rule.command) || !rule.expectOutput) {
        failures.push({ id, reason: 'missing_coupled_proof', detail: 'check the content with command and expectOutput' })
      } else {
        for (const detail of checkCommand(execute(rule.command), rule, options.timeoutMs)) failures.push({ id, reason: 'coupled_content_failed', detail })
      }
    }
  }
  for (const reg of spec.regressionSuite) {
    const run = execute(reg.command)
    const reasons = checkCommand(run, reg, options.timeoutMs)
    for (const detail of reasons) failures.push({ id: `regression:${reg.id}`, reason: 'regression_failed', detail })
    regressionSuite.push({ id: reg.id, round: reg.round, ok: !reasons.length, exitCode: run.exitCode, failures: reasons })
  }
  return { criteria, executedPassed, executedTotal, regressionSuite, regressionPassed: regressionSuite.filter(r => r.ok).length,
    regressionTotal: regressionSuite.length, manualSigned, manualPending: pendingManualGates.length, pendingManualGates }
}

function report(options, root, payload) {
  writeOutIfRequested(options, root, payload)
  if (options.json) console.log(JSON.stringify(payload, null, 2))
  else {
    const label = options.preview ? 'preview only' : options.mode
    const log = payload.ok ? console.log : console.error
    if (payload.recorded) {
      log(`Registered in ${PROJECT}. No checks ran. Review and commit it, then run --project --base <ref>.`)
    } else if (payload.executedTotal !== undefined) {
      log(`verify-acceptance (${label}): ${payload.executedPassed}/${payload.executedTotal} executed criterion/criteria and ${payload.regressionPassed}/${payload.regressionTotal} regression check(s) passed; manual gates: ${payload.manualSigned} signed, ${payload.manualPending} pending`)
    }
    if (payload.coverage) log(`Session reconciliation: ${payload.coverage.reviewed}/${payload.coverage.expected} IDs, matched=${payload.coverage.matched}`)
    for (const b of payload.blockers ?? []) {
      if (b.waived) log(`Waiver [${b.id}] ${b.waivedBy}: ${b.trackingRef}`)
    }
    for (const gate of payload.pendingManualGates ?? []) console.error(`verify-acceptance pending [${gate.id}] (inspector=${gate.inspector}): ${gate.pendingReason}`)
    for (const f of payload.failures) console.error(`verify-acceptance failed [${f.id}] (${f.reason}): ${f.detail}`)
    if (payload.runtimeDrift && !payload.runtimeDrift.clean) printDrift('verify-acceptance (worktree mutated during execution)', payload.runtimeDrift)
    if (payload.snapshotDrift && !payload.snapshotDrift.clean) printDrift('verify-acceptance (--check-snapshot)', payload.snapshotDrift)
    log(`verify-acceptance (${label}): ok=${payload.ok}, ready=${payload.ready}`)
  }
  return payload.ok ? 0 : 1
}
function main() {
  const options = readCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`verify-acceptance (sustainable-engineering) ${VERSION}`)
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
  const failures = []
  const payload = { mode: options.mode, ok: false, ready: false, preview: !!options.preview, failures, warnings: [] }
  const base = options.base !== undefined ? mergeBaseFor(root, options.base) : null
  if ((options.mode === 'project' || options.record) && (!inGit || git(root, ['rev-parse', '--show-prefix']).trim())) {
    throw new UsageError('use the Git repository root for --project or --record')
  }
  const project = loadProject(root, base, inGit, failures, options.mode === 'project')
  let input = {}
  if (options.mode === 'spec') {
    input = readJson(options.spec, 'spec')
    validateSpec(input)
    if (input.blockers !== undefined) throw new UsageError('use --retro for blockers')
  } else if (options.mode === 'retro') {
    const raw = readJson(options.retro, 'retro')
    validateRetro(raw)
    const inventory = readJson(options.inventory, 'inventory')
    const coverage = checkCoverage(raw, inventory, failures)
    Object.assign(payload, { scope: raw.scope, sessionsTotal: raw.sessionsTotal, sessionsReviewed: raw.sessionsReviewed, coverage })
    input = { blockers: raw.blockers }
  } else if (!project.criteria.length && !project.regressionSuite.length && !project.blockers.length) {
    failures.push({ id: PROJECT, reason: 'missing_project', detail: 'no recorded checks' })
  }
  const merged = combine(project, input, failures)
  if (failures.length) return report(options, root, payload)
  if (options.record) {
    saveProject(root, project, merged)
    return report(options, root, { ...payload, ok: true, recorded: true })
  }
  if (!options.preview && !isDeepStrictEqual(merged, project)) {
    failures.push({ id: PROJECT, reason: 'unregistered_rule', detail: 'review and register these inputs with --record before verification' })
    return report(options, root, payload)
  }
  if (options.requireClean && git(root, ['status', '--porcelain=v1', '-z']).length) {
    failures.push({ id: 'worktree', reason: 'dirty_pre_state', detail: 'worktree was not clean before execution (--require-clean)' })
    return report(options, root, { ...payload, preCleanOk: false })
  }
  const preState = captureState(root)
  const spec = validateSpec(merged, true)
  const blockers = validateBlockers(merged.blockers)
  const changed = base ? resolveChangedFiles(root, base) : null
  const tempDir = mkdtempSync(join(tmpdir(), 'acceptance-gate-'))
  try {
    const execute = command => runShell(command, root, tempDir, options.timeoutMs)
    if (options.mode !== 'retro') Object.assign(payload, checkSpec(spec, options, changed, execute, failures))
    payload.blockers = checkGuards(blockers, execute, options.timeoutMs, failures)
    if (options.mode === 'project' && !spec.criteria.length && !spec.regressionSuite.length && !blockers.some(b => b.guardCommand)) {
      failures.push({ id: PROJECT, reason: 'empty_gate', detail: 'no executable checks or signed criteria' })
    }
    const postState = captureState(root)
    payload.runtimeDrift = diffStates(preState, postState)
    payload.snapshotDrift = checkSnap ? diffStates(checkSnap, postState) : null
    payload.preCleanOk = true
    payload.postCleanOk = !options.requireClean || postState.gitStatus === ''
    payload.ok = !failures.length && payload.runtimeDrift.clean && (!payload.snapshotDrift || payload.snapshotDrift.clean) && payload.postCleanOk
    payload.ready = options.mode === 'project' && payload.ok
    return report(options, root, payload)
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
