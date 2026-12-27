#!/usr/bin/env node
// doc-stewardship v1.3.0
/**
 * docs-context: compute declared minimum reading context, section-sliced working-set word budgets,
 * coupled contract files, and advisory doc-review candidates from ownership manifest fragments.
 *
 * Three mutually exclusive modes:
 *   --context <path>...   Declared minimum reading list and word count for target paths.
 *   --base <git-ref>      Advisory diff report of affected owners, coupled contracts, and doc
 *                         review candidates between merge-base(<git-ref>, HEAD) and working tree.
 *   --check               Validate manifest schema, file/anchor targets, budgets, and non-empty scopes.
 *
 * Output is declared context and advisory review candidates, never a semantic proof that docs
 * match code. Zero dependencies; Node.js >= 24.
 *
 * Exit codes: 0 valid report/check (including advisory reminders), 1 missing declared doc/note/
 * coupled/anchor target or exceeded working-set budget, 2 usage, schema, empty-scope, or Git error.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const VERSION = '1.3.0'
const DEFAULT_MANIFEST = 'scripts/governance/docs-ownership.manifest.json'
const GLOB_META = /[*?{}]/u
const TOP_KEYS = new Set(['version', 'roles', 'owners', 'maxContextWords'])
const OWNER_KEYS = new Set(['id', 'paths', 'exclude', 'docs', 'read', 'coupled', 'maxContextWords', 'allowEmpty'])
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu
const CJK_PUNCTUATION_ONLY = /^[\u3000-\u303f\uff00-\uff65]+$/u
const DENSE_TOKEN_CHARS = 200
const DENSE_BYTES_PER_WORD = 20
const SKILL_TEMPLATE_AGENTS = /(?:^|\/)skills\/[^/]+\/templates\/AGENTS\.md$/u
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u
const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/u

const HELP = `Usage: node docs-context.mjs [--root <dir>] [--manifest <file-or-glob>]...
         (--context <repo-path>... | --base <git-ref> | --check) [--role <name>]
         [--max-context-words <n>] [--json]

Compute declared minimum reading context, section slices, coupled files, and budgets from ownership maps.

Modes (choose exactly one):
  --context <repo-path>...   Print the declared minimum reading list and word budget for one or
                             more repo-relative paths (paths need not exist yet). Repeatable.
  --base <git-ref>           Compare merge-base(<git-ref>, HEAD) with the working tree (staged,
                             unstaged, untracked) using both base and current manifests, separating
                             current declared context from base-only historical candidates.
  --check                    Validate manifests, confirm declared files/anchors exist, reject
                             pinned archived notes, enforce per-owner budgets, and fail (exit 2)
                             if an owner matches zero files unless "allowEmpty": true.

Options:
  --root <dir>               Repository root (default: cwd).
  --manifest <file-or-glob>  Manifest file or glob relative to --root (repeatable; default:
                             ${DEFAULT_MANIFEST}). Fragment paths stay relative to --root.
  --role <name>              Add role-specific reads from the manifest (additive only; never
                             removes mandatory AGENTS.md or owner docs).
  --max-context-words <n>    Override working-set word budget (CJK-aware deterministic size proxy
                             with dense-file byte guards, not an exact LLM token count). Exits 1
                             when exceeded in --context, --check, or --base.
  --json                     Emit machine-readable JSON.
  --version                  Print the version.
  -h, --help                 Show this help.

Manifest v1 format (keys starting with "//" or "$" are ignored as comments):
  {
    "version": 1,
    "maxContextWords": 4000,
    "roles": { "doc-steward": ["docs/AGENTS.md"] },
    "owners": [
      {
        "id": "cli-contract",
        "paths": ["cmd/**", "packages/cli/src/**"],
        "exclude": ["**/*_test.go"],
        "docs": ["docs/cli.md#flags"],
        "coupled": ["packages/cli/src/schema.ts"],
        "read": [".agents/notes/implemented/architecture/2026-11-20-cli-errors.md#decision"]
      }
    ]
  }

Exit codes: 0 valid report/check (including advisory findings), 1 missing declared target/anchor,
pinned archived note, or exceeded budget, 2 usage, schema, unknown role, empty owner scope, or Git/environment error.`

class UsageError extends Error {}

function countWords(text) {
  return text
    .replace(CJK, ' x ')
    .split(/\s+/u)
    .filter(token => token.length > 0 && !CJK_PUNCTUATION_ONLY.test(token))
    .length
}

function measureTextCost(text) {
  const bytes = Buffer.byteLength(text, 'utf8')
  const tokens = text
    .replace(CJK, ' x ')
    .split(/\s+/u)
    .filter(token => token.length > 0 && !CJK_PUNCTUATION_ONLY.test(token))
  const words = tokens.length
  let tokenAdjusted = 0
  for (const token of tokens) {
    tokenAdjusted += token.length > DENSE_TOKEN_CHARS ? Math.ceil(token.length / 6) : 1
  }
  const byteFloor = bytes > Math.max(1, words) * DENSE_BYTES_PER_WORD ? Math.ceil(bytes / 6) : words
  const effectiveWords = Math.max(words, tokenAdjusted, byteFloor)
  return { words, bytes, effectiveWords, dense: effectiveWords > words }
}

function parsePositiveInt(value, flag) {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new UsageError(`${flag} requires a positive integer, got ${value === undefined ? 'nothing' : value}`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`${flag} exceeds safe integer range: ${value}`)
  return parsed
}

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
  return new RegExp(`^${globSource(glob)}$`, 'u')
}

function validateRelPath(value, what, { allowGlob = false } = {}) {
  if (typeof value !== 'string' || value.length === 0) throw new UsageError(`${what} must be a non-empty path string`)
  if (isAbsolute(value) || value.startsWith('/') || value.includes('\\')) {
    throw new UsageError(`${what}: path must be a relative forward-slash path inside --root, got ${JSON.stringify(value)}`)
  }
  const rawSegments = value.split('/')
  if (rawSegments.includes('..')) {
    throw new UsageError(`${what}: path must stay inside --root, got ${JSON.stringify(value)}`)
  }
  if (!allowGlob && GLOB_META.test(value)) {
    throw new UsageError(`${what}: plain file path required (globs not allowed), got ${JSON.stringify(value)}`)
  }
  if (!allowGlob && /[#:\n\r]/u.test(value)) {
    throw new UsageError(`${what}: plain file path required without anchors or line numbers, got ${JSON.stringify(value)}`)
  }
  const normalized = rawSegments.filter(seg => seg.length > 0 && seg !== '.').join('/')
  if (normalized.length === 0) throw new UsageError(`${what}: invalid path ${JSON.stringify(value)}`)
  return normalized
}

function parseDocTarget(value, what) {
  if (typeof value !== 'string' || value.length === 0) throw new UsageError(`${what} must be a non-empty path string`)
  const hashIdx = value.indexOf('#')
  if (hashIdx === -1) return validateRelPath(value, what)
  if (value.indexOf('#', hashIdx + 1) !== -1) {
    throw new UsageError(`${what}: at most one #anchor allowed, got ${JSON.stringify(value)}`)
  }
  const filePart = validateRelPath(value.slice(0, hashIdx), what)
  const rawAnchor = value.slice(hashIdx + 1)
  if (!/\.md$/iu.test(filePart)) {
    throw new UsageError(`${what}: #anchor is only supported on Markdown (.md) targets, got ${JSON.stringify(value)}`)
  }
  if (rawAnchor.length === 0 || /\s/u.test(rawAnchor)) {
    throw new UsageError(`${what}: #anchor must be non-empty without whitespace, got ${JSON.stringify(value)}`)
  }
  return `${filePart}#${rawAnchor.toLowerCase()}`
}

function splitTarget(target) {
  const idx = target.indexOf('#')
  if (idx === -1) return { file: target, anchor: null }
  return { file: target.slice(0, idx), anchor: target.slice(idx + 1) }
}

function readCliOptions(argv) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      tokens: true,
      options: {
        root: { type: 'string' },
        manifest: { type: 'string', multiple: true },
        context: { type: 'string', multiple: true },
        base: { type: 'string' },
        check: { type: 'boolean' },
        role: { type: 'string' },
        'max-context-words': { type: 'string' },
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
    manifests: [],
    context: [],
    hasContext: false,
    base: undefined,
    check: false,
    role: undefined,
    maxContextWords: undefined,
    json: false,
    help: false,
    version: false,
  }
  let inContext = false
  for (const tok of parsed.tokens) {
    if (tok.kind === 'positional' && inContext) {
      options.context.push(validateRelPath(tok.value, '--context'))
      continue
    }
    if (tok.kind !== 'option') throw new UsageError(`unknown argument: ${tok.value ?? '--'}`)
    inContext = false
    if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'json') options.json = true
    else if (tok.name === 'check') options.check = true
    else if (tok.name === 'max-context-words') options.maxContextWords = parsePositiveInt(tok.value, '--max-context-words')
    else if (tok.name === 'context') {
      options.hasContext = true
      if (tok.value.startsWith('-')) throw new UsageError(`--context requires a value, not an option: ${tok.value}`)
      options.context.push(validateRelPath(tok.value, '--context'))
      inContext = true
    } else {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} requires a value, not an option: ${tok.value}`)
      if (tok.name === 'manifest') options.manifests.push(tok.value)
      else options[tok.name] = tok.value
    }
  }
  if (options.help || options.version) return options
  const modeCount = Number(options.hasContext) + Number(options.base !== undefined) + Number(options.check)
  if (modeCount !== 1) throw new UsageError('choose exactly one mode: --context <path>..., --base <git-ref>, or --check')
  if (options.check && options.role !== undefined) throw new UsageError('--role applies only with --context or --base')
  if (options.manifests.length === 0) options.manifests.push(DEFAULT_MANIFEST)
  options.manifests = options.manifests.map(sel => validateRelPath(sel, '--manifest', { allowGlob: true }))
  return options
}

function isGitWorkTree(root) {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() === 'true'
  } catch (error) {
    if (error.code === 'ENOENT') return false
    const stderr = String(error.stderr ?? '')
    if (/not a git repository/iu.test(stderr)) return false
    throw new UsageError(`git rev-parse failed in ${root}: ${stderr.trim() || error.message}`)
  }
}

function git(root, args, quiet = false) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (quiet) return null
    if (error.code === 'ENOENT') throw new UsageError('--base needs git, which is not installed or not on PATH')
    const stderr = String(error.stderr ?? '').trim()
    if (/not a git repository/iu.test(stderr)) throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
    throw new UsageError(`git ${args[0]} failed: ${stderr || error.message}`)
  }
}

function listRegularFiles(root) {
  if (isGitWorkTree(root)) {
    let output
    try {
      output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw new UsageError(`git ls-files failed: ${String(error.stderr || error.message).trim()}`)
    }
    const files = []
    for (const path of output.split('\0')) {
      if (!path) continue
      let stat
      try {
        stat = lstatSync(join(root, path), { throwIfNoEntry: false })
      } catch (error) {
        throw new UsageError(`cannot stat ${path}: ${error.message}`)
      }
      if (stat?.isFile()) files.push(path)
    }
    return files.sort()
  }
  const files = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      throw new UsageError(`cannot scan directory ${relative(root, dir) || '.'}: ${error.message}`)
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) files.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return files.sort()
}

function isCommentKey(key) {
  return key.startsWith('//') || key.startsWith('$')
}

function parseFragment(text, label) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new UsageError(`${label} is not valid JSON: ${error.message}`)
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new UsageError(`${label} must be a JSON object`)
  }
  for (const key of Object.keys(raw)) {
    if (!isCommentKey(key) && !TOP_KEYS.has(key)) throw new UsageError(`${label}: unknown top-level key "${key}"`)
  }
  if (raw.version !== 1) throw new UsageError(`${label}: "version" must be 1, got ${JSON.stringify(raw.version)}`)

  let maxContextWords = null
  if (raw.maxContextWords !== undefined) {
    if (!Number.isSafeInteger(raw.maxContextWords) || raw.maxContextWords <= 0) {
      throw new UsageError(`${label}: "maxContextWords" must be a positive integer, got ${JSON.stringify(raw.maxContextWords)}`)
    }
    maxContextWords = raw.maxContextWords
  }

  const roles = new Map()
  if (raw.roles !== undefined) {
    if (typeof raw.roles !== 'object' || raw.roles === null || Array.isArray(raw.roles)) {
      throw new UsageError(`${label}: "roles" must be an object mapping role names to file arrays`)
    }
    for (const [roleName, files] of Object.entries(raw.roles)) {
      if (isCommentKey(roleName)) continue
      if (!Array.isArray(files) || files.length === 0) {
        throw new UsageError(`${label}: role "${roleName}" must list at least one file path`)
      }
      roles.set(roleName, files.map((file, idx) => parseDocTarget(file, `${label} roles.${roleName}[${idx}]`)))
    }
  }

  if (!Array.isArray(raw.owners) || raw.owners.length === 0) {
    throw new UsageError(`${label}: "owners" must be a non-empty array`)
  }
  const owners = raw.owners.map((entry, index) => {
    const ctx = `${label} owners[${index}]`
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new UsageError(`${ctx} must be an object`)
    }
    for (const key of Object.keys(entry)) {
      if (!isCommentKey(key) && !OWNER_KEYS.has(key)) throw new UsageError(`${ctx}: unknown key "${key}"`)
    }
    if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
      throw new UsageError(`${ctx}: "id" must be a non-empty string`)
    }
    if (!Array.isArray(entry.paths) || entry.paths.length === 0) {
      throw new UsageError(`${ctx} (${entry.id}): "paths" must be a non-empty array`)
    }
    if (!Array.isArray(entry.docs) || entry.docs.length === 0) {
      throw new UsageError(`${ctx} (${entry.id}): "docs" must be a non-empty array`)
    }
    const paths = entry.paths.map((pat, idx) => validateRelPath(pat, `${ctx} (${entry.id}).paths[${idx}]`, { allowGlob: true }))
    const exclude = entry.exclude === undefined ? [] : (
      Array.isArray(entry.exclude)
        ? entry.exclude.map((pat, idx) => validateRelPath(pat, `${ctx} (${entry.id}).exclude[${idx}]`, { allowGlob: true }))
        : (() => { throw new UsageError(`${ctx} (${entry.id}): "exclude" must be an array`) })()
    )
    const docs = [...new Set(entry.docs.map((doc, idx) => parseDocTarget(doc, `${ctx} (${entry.id}).docs[${idx}]`)))].sort()
    const read = entry.read === undefined ? [] : (
      Array.isArray(entry.read)
        ? [...new Set(entry.read.map((item, idx) => parseDocTarget(item, `${ctx} (${entry.id}).read[${idx}]`)))].sort()
        : (() => { throw new UsageError(`${ctx} (${entry.id}): "read" must be an array`) })()
    )
    const coupled = entry.coupled === undefined ? [] : (
      Array.isArray(entry.coupled)
        ? [...new Set(entry.coupled.map((item, idx) => validateRelPath(item, `${ctx} (${entry.id}).coupled[${idx}]`)))].sort()
        : (() => { throw new UsageError(`${ctx} (${entry.id}): "coupled" must be an array`) })()
    )
    let ownerMaxWords = null
    if (entry.maxContextWords !== undefined) {
      if (!Number.isSafeInteger(entry.maxContextWords) || entry.maxContextWords <= 0) {
        throw new UsageError(`${ctx} (${entry.id}): "maxContextWords" must be a positive integer, got ${JSON.stringify(entry.maxContextWords)}`)
      }
      ownerMaxWords = entry.maxContextWords
    }
    if (entry.allowEmpty !== undefined && typeof entry.allowEmpty !== 'boolean') {
      throw new UsageError(`${ctx} (${entry.id}): "allowEmpty" must be a boolean`)
    }
    return {
      id: entry.id.trim(),
      manifest: label,
      paths,
      pathRegexes: paths.map(compileGlob),
      exclude,
      excludeRegexes: exclude.map(compileGlob),
      docs,
      read,
      coupled,
      maxContextWords: ownerMaxWords,
      allowEmpty: Boolean(entry.allowEmpty),
    }
  })

  return { label, maxContextWords, roles, owners }
}

function emptyMerged() {
  return { manifests: [], maxContextWords: null, roles: new Map(), owners: [], ownerById: new Map() }
}

function mergeFragments(fragments) {
  if (fragments.length === 0) return emptyMerged()
  const roles = new Map()
  const owners = []
  const seenIds = new Map()
  let maxContextWords = null
  for (const fragment of fragments) {
    if (fragment.maxContextWords !== null) {
      maxContextWords = maxContextWords === null ? fragment.maxContextWords : Math.min(maxContextWords, fragment.maxContextWords)
    }
    for (const [roleName, files] of fragment.roles) {
      const existing = roles.get(roleName) ?? new Set()
      for (const file of files) existing.add(file)
      roles.set(roleName, existing)
    }
    for (const owner of fragment.owners) {
      if (seenIds.has(owner.id)) {
        throw new UsageError(`duplicate owner id "${owner.id}" in ${owner.manifest} and ${seenIds.get(owner.id)}`)
      }
      seenIds.set(owner.id, owner.manifest)
      owners.push(owner)
    }
  }
  const mergedRoles = new Map([...roles.entries()].map(([name, set]) => [name, [...set].sort()]))
  owners.sort((a, b) => a.id.localeCompare(b.id))
  return { manifests: fragments.map(f => f.label), maxContextWords, roles: mergedRoles, owners, ownerById: new Map(owners.map(o => [o.id, o])) }
}

function resolveCurrentManifests(root, selectors, repoFiles, { allowMissing = false } = {}) {
  const selected = new Set()
  const matchedSelectors = new Set()
  for (const selector of selectors) {
    if (GLOB_META.test(selector)) {
      const regex = compileGlob(selector)
      const matches = repoFiles.filter(file => regex.test(file))
      if (matches.length === 0) {
        if (!allowMissing) throw new UsageError(`--manifest glob matched no files: ${selector}`)
        continue
      }
      matchedSelectors.add(selector)
      for (const match of matches) selected.add(match)
    } else {
      const full = resolve(root, selector)
      let isFile
      try {
        isFile = existsSync(full) && statSync(full).isFile()
      } catch (error) {
        throw new UsageError(`cannot stat manifest ${selector}: ${error.message}`)
      }
      if (!isFile) {
        if (!allowMissing) throw new UsageError(`manifest not found: ${selector}`)
        continue
      }
      matchedSelectors.add(selector)
      selected.add(selector)
    }
  }
  const ordered = [...selected].sort()
  const merged = mergeFragments(ordered.map((rel) => {
    let text
    try {
      text = readFileSync(resolve(root, rel), 'utf8')
    } catch (error) {
      throw new UsageError(`cannot read manifest ${rel}: ${error.message}`)
    }
    return parseFragment(text, rel)
  }))
  return { merged, matchedSelectors }
}

function resolveBaseManifests(root, mergeBase, selectors) {
  const tree = git(root, ['ls-tree', '-r', '-z', mergeBase])
  const baseFiles = []
  for (const record of tree.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab === -1) continue
    const mode = record.slice(0, 6)
    if (mode === '100644' || mode === '100755') baseFiles.push(record.slice(tab + 1))
  }
  const baseFileSet = new Set(baseFiles)
  const selected = new Set()
  const matchedSelectors = new Set()
  for (const selector of selectors) {
    if (GLOB_META.test(selector)) {
      const regex = compileGlob(selector)
      const matches = baseFiles.filter(file => regex.test(file))
      if (matches.length > 0) matchedSelectors.add(selector)
      for (const file of matches) selected.add(file)
    } else if (baseFileSet.has(selector)) {
      matchedSelectors.add(selector)
      selected.add(selector)
    }
  }
  if (selected.size === 0) return { merged: null, matchedSelectors }
  const ordered = [...selected].sort()
  const merged = mergeFragments(ordered.map(rel => parseFragment(git(root, ['show', `${mergeBase}:./${rel}`]), `${rel} (at base)`)))
  return { merged, matchedSelectors }
}

function isRegularFile(root, relPath) {
  try {
    const full = resolve(root, relPath)
    return existsSync(full) && statSync(full).isFile()
  } catch {
    return false
  }
}

function visibleBlocks(text) {
  const lines = text.split(/\r?\n/u)
  let frontMatterEnd = 0
  if (lines[0] === '---') {
    const close = lines.findIndex((line, index) => index > 0 && (line === '---' || line === '...'))
    if (close !== -1) frontMatterEnd = close + 1
  }
  const out = []
  let fence
  let inComment = false
  let inIndented = false
  let inList = false
  let previousBlank = true
  lines.forEach((line, index) => {
    if (index < frontMatterEnd) return out.push('')
    if (fence) {
      const marker = FENCE.exec(line)
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && line.trim() === marker[1]) fence = undefined
      return out.push('')
    }
    if (!inComment) {
      const blank = line.trim() === ''
      const indented = !blank && /^(?: {4}|\t)/u.test(line)
      if (inIndented) {
        if (indented || blank) {
          previousBlank = blank
          return out.push('')
        }
        inIndented = false
      } else if (indented && previousBlank && !inList) {
        inIndented = true
        previousBlank = false
        return out.push('')
      }
      const marker = FENCE.exec(line)
      if (marker) {
        fence = marker[1]
        previousBlank = false
        return out.push('')
      }
    }
    let visible = ''
    let rest = line
    while (rest.length > 0) {
      if (inComment) {
        const end = rest.indexOf('-->')
        if (end === -1) break
        visible += ' '.repeat(end + 3)
        rest = rest.slice(end + 3)
        inComment = false
      } else {
        const start = rest.indexOf('<!--')
        if (start === -1) {
          visible += rest
          break
        }
        visible += rest.slice(0, start)
        rest = rest.slice(start + 4)
        visible += '    '
        inComment = true
      }
    }
    out.push(visible)
    if (visible.trim() === '') previousBlank = true
    else {
      if (LIST_ITEM.test(visible)) inList = true
      else if (!/^\s/u.test(visible)) inList = false
      previousBlank = false
    }
  })
  return out
}

function unwrapInlineCode(text) {
  return text.replace(/(`+)([^`\n][\s\S]*?)\1/gu, '$2')
}

function blankInlineCode(text) {
  return text.replace(/(`+)[^`\n][\s\S]*?\1/gu, match => match.replace(/[^\n]/gu, ' '))
}

function slug(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\- _]/gu, '')
    .replace(/ /gu, '-')
}

function sumRangeCost(info, startLine, endLine) {
  let words = 0
  let effectiveWords = 0
  let covered = 0
  for (const seg of info.segments) {
    if (seg.startLine >= startLine && seg.endLine <= endLine) {
      words += seg.words
      effectiveWords += seg.effectiveWords
      covered += seg.endLine - seg.startLine + 1
    }
  }
  const bytes = (startLine === 1 && endLine === info.totalLines)
    ? info.totalBytes
    : Buffer.byteLength(info.rawLines.slice(startLine - 1, endLine).join('\n'), 'utf8')
  if (covered !== endLine - startLine + 1) {
    const fallback = measureTextCost(info.rawLines.slice(startLine - 1, endLine).join('\n'))
    return { words: fallback.words, bytes, effectiveWords: fallback.effectiveWords, dense: fallback.dense }
  }
  return { words, bytes, effectiveWords, dense: effectiveWords > words }
}

const fileInfoCache = new Map()

function inspectFile(root, relFile) {
  const abs = resolve(root, relFile)
  if (fileInfoCache.has(abs)) return fileInfoCache.get(abs)
  if (!isRegularFile(root, relFile)) {
    const missing = { exists: false, rawLines: [], totalLines: 0, totalWords: 0, totalBytes: 0, totalEffectiveWords: 0, totalDense: false, segments: [], sections: new Map() }
    fileInfoCache.set(abs, missing)
    return missing
  }
  const text = readFileSync(abs, 'utf8')
  const rawLines = text.split(/\r?\n/u)
  const totalLines = rawLines.length
  const totalBytes = Buffer.byteLength(text, 'utf8')
  const cutSet = new Set([1, totalLines + 1])
  const headings = []
  const htmlAnchors = []
  if (/\.md$/iu.test(relFile)) {
    const occurrences = new Map()
    const registerHeading = (headingText, level, startLine) => {
      const base = slug(headingText)
      let id = base
      while (occurrences.has(id)) {
        occurrences.set(base, occurrences.get(base) + 1)
        id = `${base}-${occurrences.get(base)}`
      }
      occurrences.set(id, 0)
      headings.push({ id, level, startLine })
      cutSet.add(startLine)
    }
    const blockLines = visibleBlocks(text)
    const noCodeLines = blankInlineCode(blockLines.join('\n')).split('\n')
    const isParagraph = line => line.trim() !== '' && !/^\s{0,3}(?:#{1,6}(?:\s|$)|>|\||(?:=+|-+)\s*$)/u.test(line) && !LIST_ITEM.test(line)
    blockLines.forEach((line, index) => {
      const atx = /^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/u.exec(line)
      if (atx) {
        registerHeading(unwrapInlineCode(atx[2] ?? ''), atx[1].length, index + 1)
      } else if (/^\s{0,3}(?:=+|-+)\s*$/u.test(line) && index > 0 && isParagraph(blockLines[index - 1])) {
        let start = index - 1
        while (start > 0 && isParagraph(blockLines[start - 1])) start--
        const level = line.trim().startsWith('=') ? 1 : 2
        registerHeading(unwrapInlineCode(blockLines.slice(start, index).map(item => item.trim()).join(' ')), level, start + 1)
      }
      for (const match of (noCodeLines[index] ?? '').matchAll(/<a\s+[^>]*(?:id|name)=["']([^"']+)["']/giu)) {
        htmlAnchors.push({ id: match[1].toLowerCase(), startLine: index + 1 })
        cutSet.add(index + 1)
      }
    })
  }
  const cuts = [...cutSet].filter(n => n >= 1 && n <= totalLines + 1).sort((a, b) => a - b)
  const segments = []
  for (let i = 0; i < cuts.length - 1; i++) {
    const startLine = cuts[i]
    const endLine = cuts[i + 1] - 1
    if (startLine <= endLine) {
      const segCost = measureTextCost(rawLines.slice(startLine - 1, endLine).join('\n'))
      segments.push({ startLine, endLine, ...segCost })
    }
  }
  const info = {
    exists: true,
    rawLines,
    totalLines,
    totalWords: 0,
    totalBytes,
    totalEffectiveWords: 0,
    totalDense: false,
    segments,
    sections: new Map(),
  }
  const fullCost = sumRangeCost(info, 1, totalLines)
  info.totalWords = fullCost.words
  info.totalEffectiveWords = fullCost.effectiveWords
  info.totalDense = fullCost.dense
  for (const anchor of htmlAnchors) {
    if (!info.sections.has(anchor.id)) {
      const secCost = sumRangeCost(info, anchor.startLine, totalLines)
      info.sections.set(anchor.id, { startLine: anchor.startLine, endLine: totalLines, ...secCost })
    }
  }
  for (let i = 0; i < headings.length; i++) {
    const current = headings[i]
    let endLine = totalLines
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= current.level) {
        endLine = headings[j].startLine - 1
        break
      }
    }
    const secCost = sumRangeCost(info, current.startLine, endLine)
    info.sections.set(current.id, { startLine: current.startLine, endLine, ...secCost })
  }
  fileInfoCache.set(abs, info)
  return info
}

function measureTarget(root, target) {
  const { file, anchor } = splitTarget(target)
  const info = inspectFile(root, file)
  if (!info.exists) {
    return { file, anchor, exists: false, anchorExists: false, words: 0, bytes: 0, effectiveWords: 0, dense: false, startLine: null, endLine: null }
  }
  if (anchor === null) {
    return { file, anchor: null, exists: true, anchorExists: true, words: info.totalWords, bytes: info.totalBytes, effectiveWords: info.totalEffectiveWords, dense: info.totalDense, startLine: 1, endLine: info.totalLines }
  }
  const sec = info.sections.get(anchor)
  if (!sec) {
    return { file, anchor, exists: true, anchorExists: false, words: 0, bytes: 0, effectiveWords: 0, dense: false, startLine: null, endLine: null }
  }
  return { file, anchor, exists: true, anchorExists: true, words: sec.words, bytes: sec.bytes, effectiveWords: sec.effectiveWords, dense: sec.dense, startLine: sec.startLine, endLine: sec.endLine }
}

function computeWorkingSetTotals(root, readList) {
  const intervalsByFile = new Map()
  for (const item of readList) {
    if (item.startLine === null || item.endLine === null) continue
    const { file } = splitTarget(item.path)
    const list = intervalsByFile.get(file) ?? []
    list.push([item.startLine, item.endLine])
    intervalsByFile.set(file, list)
  }
  let totalWords = 0
  let totalBytes = 0
  let effectiveWords = 0
  const denseFiles = []
  for (const [file, intervals] of intervalsByFile) {
    const info = inspectFile(root, file)
    if (!info.exists) continue
    intervals.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]))
    const merged = []
    for (const [start, end] of intervals) {
      if (merged.length === 0 || start > merged[merged.length - 1][1] + 1) {
        merged.push([start, end])
      } else if (end > merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = end
      }
    }
    let fileDense = false
    for (const [start, end] of merged) {
      const cost = sumRangeCost(info, start, end)
      totalWords += cost.words
      totalBytes += cost.bytes
      effectiveWords += cost.effectiveWords
      if (cost.dense) fileDense = true
    }
    if (fileDense) denseFiles.push(file)
  }
  denseFiles.sort()
  return { totalWords, totalBytes, effectiveWords, denseFiles }
}

function isArchivedNote(root, relFile) {
  if (/(?:^|\/)\.agents\/notes\/archived\//u.test(relFile)) return true
  if (!/(?:^|\/)\.agents\/notes\/.+\.md$/iu.test(relFile) || !isRegularFile(root, relFile)) return false
  try {
    const head = readFileSync(resolve(root, relFile), 'utf8').split(/\r?\n/u, 6)
    return /^Status:\s*archived\b/iu.test(head[2] ?? '') || /^Archived:\s*\d{4}-\d{2}-\d{2}$/u.test(head[3] ?? '')
  } catch {
    return false
  }
}

function findMissingTargets(root, merged) {
  const missing = []
  const check = (ctx, target, label) => {
    const measured = measureTarget(root, target)
    if (!measured.exists) missing.push(`${ctx}: missing ${label} "${measured.file}"`)
    else if (measured.anchor !== null && !measured.anchorExists) {
      missing.push(`${ctx}: missing anchor "#${measured.anchor}" in "${measured.file}"`)
    }
  }
  for (const owner of merged.owners) {
    const ctx = `${owner.manifest} (${owner.id})`
    for (const doc of owner.docs) check(ctx, doc, 'doc')
    for (const item of owner.read) check(ctx, item, 'read target')
    for (const item of owner.coupled) check(ctx, item, 'coupled target')
  }
  for (const [role, files] of merged.roles) {
    for (const file of files) check(`roles.${role}`, file, 'target')
  }
  return missing
}

function findArchivedTargets(root, merged) {
  const archived = []
  const check = (ctx, target) => {
    const { file } = splitTarget(target)
    if (isArchivedNote(root, file)) {
      archived.push(`${ctx}: archived note "${target}" cannot be pinned as active context; remove it or pin the superseding implemented/ note`)
    }
  }
  for (const owner of merged.owners) {
    const ctx = `${owner.manifest} (${owner.id})`
    for (const doc of owner.docs) check(ctx, doc)
    for (const item of owner.read) check(ctx, item)
    for (const item of owner.coupled) check(ctx, item)
  }
  for (const [role, files] of merged.roles) {
    for (const file of files) check(`roles.${role}`, file)
  }
  return archived
}

function ownerMatches(owner, path) {
  return owner.pathRegexes.some(re => re.test(path)) && !owner.excludeRegexes.some(re => re.test(path))
}

function ancestorAgents(root, paths) {
  const found = new Map()
  const addIfExists = (agentsPath, reason) => {
    if (SKILL_TEMPLATE_AGENTS.test(agentsPath) || !isRegularFile(root, agentsPath)) return
    const reasons = found.get(agentsPath) ?? new Set()
    reasons.add(reason)
    found.set(agentsPath, reasons)
  }
  addIfExists('AGENTS.md', 'root standing instructions')
  for (const path of paths) {
    let dir = dirname(path)
    while (dir !== '.' && dir !== '' && dir !== '/') {
      const candidate = `${dir}/AGENTS.md`
      const reason = candidate === path ? 'subtree standing instructions' : `ancestor of ${path}`
      addIfExists(candidate, reason)
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => (a.split('/').length - b.split('/').length) || a.localeCompare(b))
    .map(([path, reasons]) => ({ path, reasons: [...reasons].sort() }))
}

function buildReadingList(root, { inputPaths, ownerDocs, ownerCoupled = new Map(), roleEntries, ownerReads, allowArchived = false }) {
  const declaredFiles = [
    ...[...ownerDocs.keys()].map(target => splitTarget(target).file),
    ...ownerCoupled.keys(),
    ...[...roleEntries.keys()].map(target => splitTarget(target).file),
    ...[...ownerReads.keys()].map(target => splitTarget(target).file),
  ].filter(file => allowArchived || !isArchivedNote(root, file))
  const targetFiles = [...inputPaths, ...declaredFiles]
  const warnings = []
  if (!isRegularFile(root, 'AGENTS.md')) {
    warnings.push('root AGENTS.md not found; downstream standing instructions are unconfigured')
  }
  const instructions = ancestorAgents(root, targetFiles)

  const seen = new Map()
  const warnedArchived = new Set()
  const addReading = (path, category, reasons) => {
    if (seen.has(path)) {
      const existing = seen.get(path)
      for (const reason of reasons) existing.reasons.add(reason)
      return
    }
    const measured = measureTarget(root, path)
    if (!allowArchived && isArchivedNote(root, measured.file)) {
      if (!warnedArchived.has(path)) {
        warnedArchived.add(path)
        warnings.push(`pinned target "${path}" is an archived note (frozen history, excluded from active reading list)`)
      }
      return
    }
    seen.set(path, {
      path,
      category,
      words: measured.words,
      bytes: measured.bytes,
      effectiveWords: measured.effectiveWords,
      dense: measured.dense,
      startLine: measured.startLine,
      endLine: measured.endLine,
      reasons: new Set(reasons),
    })
  }
  for (const item of instructions) addReading(item.path, 'instructions', item.reasons)
  for (const [doc, reasons] of [...ownerDocs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    addReading(doc, 'owner-doc', [...reasons].sort())
  }
  for (const [file, reasons] of [...ownerCoupled.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    addReading(file, 'coupled', [...reasons].sort())
  }
  for (const [file, reasons] of [...roleEntries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    addReading(file, 'role-read', [...reasons].sort())
  }
  for (const [item, reasons] of [...ownerReads.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    addReading(item, 'rationale', [...reasons].sort())
  }

  const readList = [...seen.values()].map(item => ({
    path: item.path,
    category: item.category,
    words: item.words,
    bytes: item.bytes,
    effectiveWords: item.effectiveWords,
    dense: item.dense,
    startLine: item.startLine,
    endLine: item.endLine,
    reasons: [...item.reasons].sort(),
  }))
  const { totalWords, totalBytes, effectiveWords, denseFiles } = computeWorkingSetTotals(root, readList)
  if (denseFiles.length > 0) {
    warnings.push(`dense non-whitespace content in ${denseFiles.join(', ')} (${totalWords} raw word(s), ${totalBytes} B; budgeted as ${effectiveWords} effective word(s) — word budgets are size proxies, not exact token counts)`)
  }
  return { warnings, readList, totalWords, totalBytes, effectiveWords, denseFiles }
}

function resolveContextBudget(cliMaxWords, mergedMaxWords, owners) {
  if (cliMaxWords !== undefined) return cliMaxWords
  if (owners.length === 0) return mergedMaxWords ?? null
  const budgets = owners
    .map(owner => owner.maxContextWords ?? mergedMaxWords)
    .filter(budget => budget !== undefined && budget !== null)
  return budgets.length > 0 ? Math.max(...budgets) : (mergedMaxWords ?? null)
}

function computeDeclaredContext(root, merged, inputPaths, roleName, cliMaxWords) {
  if (roleName !== undefined && !merged.roles.has(roleName)) {
    throw new UsageError(`unknown --role "${roleName}"; declared roles: ${merged.roles.size > 0 ? [...merged.roles.keys()].join(', ') : '(none)'}`)
  }
  const matchedOwners = new Map()
  const unmappedPaths = []
  for (const path of inputPaths) {
    const hits = merged.owners.filter(owner => ownerMatches(owner, path))
    if (hits.length === 0) {
      unmappedPaths.push(path)
      continue
    }
    for (const owner of hits) {
      const list = matchedOwners.get(owner.id) ?? []
      list.push(path)
      matchedOwners.set(owner.id, list)
    }
  }

  const orderedOwners = [...matchedOwners.keys()].sort().map(id => merged.ownerById.get(id))
  const ownerDocs = new Map()
  const ownerCoupled = new Map()
  const ownerReads = new Map()
  for (const owner of orderedOwners) {
    for (const doc of owner.docs) {
      const reasons = ownerDocs.get(doc) ?? new Set()
      reasons.add(`owner:${owner.id}`)
      ownerDocs.set(doc, reasons)
    }
    for (const item of owner.coupled) {
      const reasons = ownerCoupled.get(item) ?? new Set()
      reasons.add(`owner:${owner.id} coupled`)
      ownerCoupled.set(item, reasons)
    }
    for (const item of owner.read) {
      const reasons = ownerReads.get(item) ?? new Set()
      reasons.add(`owner:${owner.id} rationale`)
      ownerReads.set(item, reasons)
    }
  }
  const roleEntries = new Map()
  if (roleName !== undefined) {
    for (const file of merged.roles.get(roleName)) {
      roleEntries.set(file, new Set([`role:${roleName}`]))
    }
  }
  const { warnings, readList, totalWords, totalBytes, effectiveWords } = buildReadingList(root, { inputPaths, ownerDocs, ownerCoupled, roleEntries, ownerReads })
  const maxContextWords = resolveContextBudget(cliMaxWords, merged.maxContextWords, orderedOwners)
  const overBudget = maxContextWords !== null && effectiveWords > maxContextWords

  return {
    scope: 'declared-minimum-context',
    manifests: merged.manifests,
    role: roleName ?? null,
    inputPaths,
    matchedOwners: orderedOwners.map(o => ({ id: o.id, matchedPaths: [...new Set(matchedOwners.get(o.id))].sort() })),
    unmappedPaths: [...new Set(unmappedPaths)].sort(),
    totalWords,
    totalBytes,
    effectiveWords,
    maxContextWords,
    overBudget,
    warnings,
    readList,
  }
}

function collectWorkingTreeChanges(root, ref) {
  if (git(root, ['rev-parse', '--is-inside-work-tree']).trim() !== 'true') {
    throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
  }
  const oid = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], true)
  if (oid === null) throw new UsageError(`--base ${ref} does not name a commit (fetch it first, e.g. git fetch origin)`)
  const mergeBase = git(root, ['merge-base', oid.trim(), 'HEAD']).trim()

  const diffTokens = git(root, ['diff', '--name-status', '--no-ext-diff', '-z', mergeBase]).split('\0')
  const changed = new Set()
  const deleted = new Set()
  for (let i = 0; i < diffTokens.length; ) {
    const status = diffTokens[i++]
    if (!status) break
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = diffTokens[i++]
      const newPath = diffTokens[i++]
      if (oldPath) {
        changed.add(oldPath)
        if (status.startsWith('R')) deleted.add(oldPath)
      }
      if (newPath) changed.add(newPath)
    } else {
      const path = diffTokens[i++]
      if (path) {
        changed.add(path)
        if (status === 'D') deleted.add(path)
      }
    }
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  const untrackedPaths = new Set()
  for (const path of untracked) {
    if (path) {
      changed.add(path)
      untrackedPaths.add(path)
    }
  }
  return { mergeBase, changedPaths: [...changed].sort(), deletedPaths: deleted, untrackedPaths }
}

function ownerSignature(owner) {
  return JSON.stringify({
    paths: owner.paths,
    exclude: owner.exclude,
    docs: owner.docs,
    read: owner.read,
    coupled: owner.coupled,
    maxContextWords: owner.maxContextWords,
  })
}

function runDiff(root, merged, baseMerged, baseRef, mergeBase, changedPaths, roleName, cliMaxWords, deletedPaths = new Set(), untrackedPaths = new Set()) {
  const currRoleEntries = new Map()
  const baseOnlyRoles = new Map()
  if (roleName !== undefined) {
    const currFiles = merged.roles.get(roleName)
    const baseFiles = baseMerged?.roles.get(roleName)
    if (currFiles === undefined && baseFiles === undefined) {
      const known = [...new Set([...merged.roles.keys(), ...(baseMerged ? baseMerged.roles.keys() : [])])].sort()
      throw new UsageError(`unknown --role "${roleName}"; declared roles: ${known.length > 0 ? known.join(', ') : '(none)'}`)
    }
    const currSet = new Set(currFiles ?? [])
    for (const target of [...new Set([...currSet, ...(baseFiles ?? [])])].sort()) {
      const { file } = splitTarget(target)
      if (currSet.has(target)) {
        const reasons = currRoleEntries.get(target) ?? new Set()
        reasons.add(`role:${roleName}`)
        currRoleEntries.set(target, reasons)
        if (isArchivedNote(root, file)) {
          const histReasons = baseOnlyRoles.get(target) ?? new Set()
          histReasons.add(`role:${roleName} (archived)`)
          baseOnlyRoles.set(target, histReasons)
        }
      } else {
        const reasons = baseOnlyRoles.get(target) ?? new Set()
        reasons.add(`role:${roleName} (${isRegularFile(root, file) ? 'base-only-exists' : 'base-only-missing'})`)
        baseOnlyRoles.set(target, reasons)
      }
    }
  }

  const changedSet = new Set(changedPaths)
  const hunkCache = new Map()
  const changedLineRangesForFile = (file) => {
    if (!changedSet.has(file)) return []
    if (untrackedPaths.has(file) || deletedPaths.has(file)) return [[1, Number.MAX_SAFE_INTEGER]]
    if (hunkCache.has(file)) return hunkCache.get(file)
    const diffText = git(root, ['diff', '--unified=0', '--no-ext-diff', mergeBase, '--', file])
    const ranges = []
    for (const match of diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gmu)) {
      const start = Number(match[1])
      const count = match[2] === undefined ? 1 : Number(match[2])
      if (count === 0) ranges.push([Math.max(1, start), Math.max(1, start)])
      else ranges.push([start, start + count - 1])
    }
    hunkCache.set(file, ranges)
    return ranges
  }

  const firstAdoption = baseMerged === null
  const allOwnerIds = new Set([...merged.ownerById.keys(), ...(baseMerged ? baseMerged.ownerById.keys() : [])])
  const mappingChanges = []
  const affectedOwners = []
  const currMappedPaths = new Set()
  const currMatchedOwners = []
  const currOwnerDocs = new Map()
  const currOwnerCoupled = new Map()
  const currOwnerReads = new Map()
  const baseOnlyDocs = new Map()
  const baseOnlyCoupled = new Map()
  const baseOnlyReads = new Map()

  const addReason = (map, key, reason) => {
    const reasons = map.get(key) ?? new Set()
    reasons.add(reason)
    map.set(key, reasons)
  }

  for (const id of [...allOwnerIds].sort()) {
    const curr = merged.ownerById.get(id) ?? null
    const prev = baseMerged?.ownerById.get(id) ?? null
    let mappingStatus = 'unchanged'
    if (!firstAdoption) {
      if (curr && !prev) mappingStatus = 'added'
      else if (!curr && prev) mappingStatus = 'removed'
      else if (curr && prev && ownerSignature(curr) !== ownerSignature(prev)) mappingStatus = 'modified'
      if (mappingStatus !== 'unchanged') mappingChanges.push({ id, status: mappingStatus })
    }

    const currHits = curr ? changedPaths.filter(path => ownerMatches(curr, path)) : []
    const prevHits = prev ? changedPaths.filter(path => ownerMatches(prev, path)) : []
    for (const path of currHits) currMappedPaths.add(path)
    if (currHits.length > 0) currMatchedOwners.push(curr)
    if (currHits.length === 0 && prevHits.length === 0) continue

    const activeDocs = new Set(currHits.length > 0 ? curr.docs : [])
    const histDocs = new Set(prevHits.length > 0 ? prev.docs : [])
    const allDocs = [...new Set([...activeDocs, ...histDocs])].sort()
    const docs = allDocs.map((doc) => {
      const { file, anchor } = splitTarget(doc)
      const inCurrent = activeDocs.has(doc)
      const status = inCurrent ? 'current' : (isRegularFile(root, file) ? 'base-only-exists' : 'base-only-missing')
      if (inCurrent) {
        addReason(currOwnerDocs, doc, `owner:${id}`)
        if (isArchivedNote(root, file)) addReason(baseOnlyDocs, doc, `owner:${id} (archived)`)
      } else {
        addReason(baseOnlyDocs, doc, `owner:${id} (${status})`)
      }
      const fileTouched = changedSet.has(file)
      let sectionTouched = fileTouched
      if (anchor !== null) {
        if (!fileTouched) {
          sectionTouched = false
        } else {
          const measured = measureTarget(root, doc)
          if (!measured.exists || !measured.anchorExists) sectionTouched = true
          else {
            const ranges = changedLineRangesForFile(file)
            sectionTouched = ranges.some(([start, end]) => start <= measured.endLine && end >= measured.startLine)
          }
        }
      }
      return { path: doc, touched: sectionTouched, fileTouched, sectionTouched, status }
    })

    const activeCoupled = new Set(currHits.length > 0 ? curr.coupled : [])
    const histCoupled = new Set(prevHits.length > 0 ? prev.coupled : [])
    const coupledFiles = [...new Set([...activeCoupled, ...histCoupled])].sort().map((item) => {
      const inCurrent = activeCoupled.has(item)
      const status = inCurrent ? 'current' : (isRegularFile(root, item) ? 'base-only-exists' : 'base-only-missing')
      if (inCurrent) {
        addReason(currOwnerCoupled, item, `owner:${id} coupled`)
        if (isArchivedNote(root, item)) addReason(baseOnlyCoupled, item, `owner:${id} coupled (archived)`)
      } else {
        addReason(baseOnlyCoupled, item, `owner:${id} coupled (${status})`)
      }
      return { path: item, touched: changedSet.has(item), status }
    })

    const activeReads = new Set(currHits.length > 0 ? curr.read : [])
    const histReads = new Set(prevHits.length > 0 ? prev.read : [])
    const read = [...new Set([...activeReads, ...histReads])].sort()
    for (const item of read) {
      const { file } = splitTarget(item)
      const inCurrent = activeReads.has(item)
      const status = inCurrent ? 'current' : (isRegularFile(root, file) ? 'base-only-exists' : 'base-only-missing')
      if (inCurrent) {
        addReason(currOwnerReads, item, `owner:${id} rationale`)
        if (isArchivedNote(root, file)) addReason(baseOnlyReads, item, `owner:${id} rationale (archived)`)
      } else {
        addReason(baseOnlyReads, item, `owner:${id} rationale (${status})`)
      }
    }

    affectedOwners.push({
      id,
      mappingStatus,
      affectedPaths: [...new Set([...currHits, ...prevHits])].sort(),
      reviewCandidates: docs,
      coupledFiles,
      read,
    })
  }

  const unmappedPaths = changedPaths.filter(path => !currMappedPaths.has(path))
  const declared = buildReadingList(root, {
    inputPaths: changedPaths,
    ownerDocs: currOwnerDocs,
    ownerCoupled: currOwnerCoupled,
    roleEntries: currRoleEntries,
    ownerReads: currOwnerReads,
    allowArchived: false,
  })
  const hasBaseOnly = baseOnlyDocs.size > 0 || baseOnlyCoupled.size > 0 || baseOnlyRoles.size > 0 || baseOnlyReads.size > 0
  let historicalCandidates = []
  let candidateWords = 0
  let candidateBytes = 0
  if (hasBaseOnly) {
    const currentPaths = new Set(declared.readList.map(item => item.path))
    const baseList = buildReadingList(root, {
      inputPaths: [],
      ownerDocs: baseOnlyDocs,
      ownerCoupled: baseOnlyCoupled,
      roleEntries: baseOnlyRoles,
      ownerReads: baseOnlyReads,
      allowArchived: true,
    })
    historicalCandidates = baseList.readList.filter(item => !currentPaths.has(item.path))
    const candTotals = computeWorkingSetTotals(root, historicalCandidates)
    candidateWords = candTotals.totalWords
    candidateBytes = candTotals.totalBytes
  }

  const maxContextWords = resolveContextBudget(cliMaxWords, merged.maxContextWords, currMatchedOwners)
  const warnings = [...declared.warnings]
  if (maxContextWords !== null && declared.effectiveWords > maxContextWords) {
    const basis = declared.effectiveWords > declared.totalWords
      ? `${declared.effectiveWords} effective word(s) (${declared.totalWords} raw, ${declared.totalBytes} B)`
      : `${declared.totalWords} word(s)`
    warnings.push(`declared context ${basis} exceeds budget ${maxContextWords}`)
  }
  return {
    mode: 'advisory-diff',
    base: baseRef,
    mergeBase,
    firstAdoption,
    manifests: merged.manifests,
    baseManifests: baseMerged?.manifests ?? [],
    role: roleName ?? null,
    changedPaths,
    mappingChanges,
    affectedOwners,
    unmappedPaths,
    totalWords: declared.totalWords,
    totalBytes: declared.totalBytes,
    effectiveWords: declared.effectiveWords,
    maxContextWords,
    declaredContext: declared.readList,
    historicalCandidates,
    candidateWords,
    candidateBytes,
    warnings,
  }
}

function appendReadList(lines, readList, header = 'Read list (declared minimum context):') {
  if (readList.length === 0) return
  lines.push(header)
  for (const item of readList) {
    const effective = item.effectiveWords > item.words ? `, eff ${item.effectiveWords}w` : ''
    const sliceMeta = item.startLine !== null ? `${item.words}w / ${item.bytes}B${effective}, L${item.startLine}-L${item.endLine}; ` : 'missing; '
    lines.push(`  [${item.category}] ${item.path} (${sliceMeta}${item.reasons.join('; ')})`)
  }
}

function formatContextText(result) {
  const budget = result.maxContextWords !== null ? ` / ${result.maxContextWords}` : ''
  const effective = result.effectiveWords > result.totalWords ? ` [effective ${result.effectiveWords}w]` : ''
  const lines = [`docs-context (${result.scope}): ${result.readList.length} file(s), ${result.totalWords}${budget} word(s), ${result.totalBytes} B${effective} from ${result.manifests.length} manifest(s)`]
  for (const warning of result.warnings) lines.push(`warning: ${warning}`)
  appendReadList(lines, result.readList)
  if (result.unmappedPaths.length > 0) {
    lines.push(`Unmapped paths (no declared owner; verify manually if cross-cutting): ${result.unmappedPaths.join(', ')}`)
  }
  return lines.join('\n')
}

function formatDiffText(result) {
  const budget = result.maxContextWords !== null ? ` / ${result.maxContextWords}` : ''
  const effective = result.effectiveWords > result.totalWords ? ` [effective ${result.effectiveWords}w]` : ''
  const lines = [
    `docs-context (advisory diff against ${result.base} @ ${result.mergeBase.slice(0, 12)}): ${result.changedPaths.length} changed path(s), ${result.affectedOwners.length} affected owner(s), ${result.totalWords}${budget} word(s), ${result.totalBytes} B${effective}`,
  ]
  if (result.firstAdoption) lines.push('note: no ownership manifest existed at merge-base (first adoption)')
  for (const warning of result.warnings) lines.push(`warning: ${warning}`)
  appendReadList(lines, result.declaredContext)
  if (result.historicalCandidates.length > 0) {
    appendReadList(
      lines,
      result.historicalCandidates,
      `Historical candidates (base-only mappings; excluded from current required budget: ${result.candidateWords} word(s), ${result.candidateBytes} B):`,
    )
  }
  if (result.mappingChanges.length > 0) {
    lines.push(`Mapping changes: ${result.mappingChanges.map(item => `${item.id} (${item.status})`).join(', ')}`)
  }
  if (result.changedPaths.length === 0) {
    lines.push('No working-tree changes relative to merge-base.')
    return lines.join('\n')
  }
  for (const owner of result.affectedOwners) {
    const tag = owner.mappingStatus !== 'unchanged' ? ` [mapping ${owner.mappingStatus}]` : ''
    lines.push(`Owner ${owner.id}${tag}:`)
    lines.push(`  changed: ${owner.affectedPaths.join(', ')}`)
    for (const doc of owner.reviewCandidates) {
      const { anchor } = splitTarget(doc.path)
      let state = 'untouched — review candidate'
      if (doc.sectionTouched) state = 'touched — still verify semantics'
      else if (doc.fileTouched && anchor !== null) state = `file touched outside #${anchor} — section untouched, review candidate`
      const origin = doc.status === 'current' ? '' : `, ${doc.status}`
      lines.push(`  doc: ${doc.path} (${state}${origin})`)
    }
    for (const item of owner.coupledFiles) {
      const state = item.touched ? 'touched' : 'untouched — coupled contract'
      const origin = item.status === 'current' ? '' : `, ${item.status}`
      lines.push(`  coupled: ${item.path} (${state}${origin})`)
    }
    if (owner.read.length > 0) lines.push(`  read: ${owner.read.join(', ')}`)
  }
  if (result.unmappedPaths.length > 0) {
    lines.push(`Unmapped changed paths (no declared owner): ${result.unmappedPaths.join(', ')}`)
  }
  return lines.join('\n')
}

function main() {
  const options = readCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`docs-context (doc-stewardship) ${VERSION}`)
    return 0
  }
  const root = resolve(options.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`root is not a directory: ${options.root}`)

  const needsRepoScan = options.check || options.manifests.some(sel => GLOB_META.test(sel))
  const repoFiles = needsRepoScan ? listRegularFiles(root) : []

  if (options.base !== undefined) {
    const { mergeBase, changedPaths, deletedPaths, untrackedPaths } = collectWorkingTreeChanges(root, options.base)
    const baseResolved = resolveBaseManifests(root, mergeBase, options.manifests)
    const currResolved = resolveCurrentManifests(root, options.manifests, repoFiles, { allowMissing: true })
    for (const selector of options.manifests) {
      if (!currResolved.matchedSelectors.has(selector) && !baseResolved.matchedSelectors.has(selector)) {
        throw new UsageError(GLOB_META.test(selector)
          ? `--manifest glob matched no files at current or ${options.base}: ${selector}`
          : `manifest not found at current or ${options.base}: ${selector}`)
      }
    }
    const missing = findMissingTargets(root, currResolved.merged)
    if (missing.length > 0) {
      if (options.json) console.error(JSON.stringify({ ok: false, missingTargets: missing }, null, 2))
      else {
        console.error(`docs-context failed (${missing.length} missing declared target(s)):`)
        for (const item of missing) console.error(`  ${item}`)
      }
      return 1
    }
    const result = runDiff(root, currResolved.merged, baseResolved.merged, options.base, mergeBase, changedPaths, options.role, options.maxContextWords, deletedPaths, untrackedPaths)
    console.log(options.json ? JSON.stringify(result, null, 2) : formatDiffText(result))
    if (options.maxContextWords !== undefined && result.effectiveWords > options.maxContextWords) {
      console.error(`docs-context failed: declared context ${result.effectiveWords} effective word(s) (${result.totalWords} raw, ${result.totalBytes} B) exceeds --max-context-words ${options.maxContextWords}`)
      return 1
    }
    return 0
  }

  const { merged } = resolveCurrentManifests(root, options.manifests, repoFiles)
  const missing = findMissingTargets(root, merged)
  if (missing.length > 0) {
    if (options.json) console.error(JSON.stringify({ ok: false, missingTargets: missing }, null, 2))
    else {
      console.error(`docs-context failed (${missing.length} missing declared target(s)):`)
      for (const item of missing) console.error(`  ${item}`)
    }
    return 1
  }

  if (options.check) {
    const archivedPins = findArchivedTargets(root, merged)
    if (archivedPins.length > 0) {
      if (options.json) console.error(JSON.stringify({ ok: false, archivedTargets: archivedPins }, null, 2))
      else {
        console.error(`docs-context failed (${archivedPins.length} archived note pin(s)):`)
        for (const item of archivedPins) console.error(`  ${item}`)
      }
      return 1
    }
    const coverage = []
    const budgetViolations = []
    for (const owner of merged.owners) {
      const count = repoFiles.filter(file => ownerMatches(owner, file)).length
      if (count === 0 && !owner.allowEmpty) {
        throw new UsageError(`${owner.manifest} (${owner.id}): owner paths match zero files under ${root}; fix paths or set "allowEmpty": true`)
      }
      const ownerDocs = new Map(owner.docs.map(doc => [doc, new Set([`owner:${owner.id}`])]))
      const ownerCoupled = new Map(owner.coupled.map(item => [item, new Set([`owner:${owner.id} coupled`])]))
      const ownerReads = new Map(owner.read.map(item => [item, new Set([`owner:${owner.id} rationale`])]))
      const { totalWords: contextWords, totalBytes: contextBytes, effectiveWords: contextEffectiveWords } = buildReadingList(root, { inputPaths: [], ownerDocs, ownerCoupled, roleEntries: new Map(), ownerReads })
      const ownerBudget = resolveContextBudget(options.maxContextWords, merged.maxContextWords, [owner])
      if (ownerBudget !== null && contextEffectiveWords > ownerBudget) {
        const basis = contextEffectiveWords > contextWords ? `${contextEffectiveWords} effective word(s) (${contextWords} raw, ${contextBytes} B)` : `${contextWords} word(s)`
        budgetViolations.push(`${owner.manifest} (${owner.id}): context ${basis} exceeds budget ${ownerBudget}`)
      }
      coverage.push({ id: owner.id, manifest: owner.manifest, matchedFiles: count, contextWords, contextBytes, contextEffectiveWords, maxContextWords: ownerBudget, allowEmpty: owner.allowEmpty })
    }
    if (budgetViolations.length > 0) {
      if (options.json) console.error(JSON.stringify({ ok: false, manifests: merged.manifests, owners: coverage, budgetViolations }, null, 2))
      else {
        console.error(`docs-context failed (${budgetViolations.length} working-set budget violation(s)):`)
        for (const item of budgetViolations) console.error(`  ${item}`)
      }
      return 1
    }
    if (options.json) console.log(JSON.stringify({ ok: true, manifests: merged.manifests, maxContextWords: options.maxContextWords ?? merged.maxContextWords ?? null, owners: coverage }, null, 2))
    else {
      console.log(`docs-context: ${merged.owners.length} owner(s) across ${merged.manifests.length} manifest(s) valid.`)
      for (const row of coverage) {
        const budget = row.maxContextWords !== null ? ` / ${row.maxContextWords}` : ''
        const effective = row.contextEffectiveWords > row.contextWords ? ` [effective ${row.contextEffectiveWords}w]` : ''
        const note = row.allowEmpty ? ' (allowEmpty)' : ''
        console.log(`  ${row.id}: ${row.matchedFiles} file(s), ${row.contextWords}${budget} word(s), ${row.contextBytes} B${effective}${note}`)
      }
    }
    return 0
  }

  const result = computeDeclaredContext(root, merged, options.context, options.role, options.maxContextWords)
  console.log(options.json ? JSON.stringify(result, null, 2) : formatContextText(result))
  if (result.overBudget) {
    const basis = result.effectiveWords > result.totalWords ? `${result.effectiveWords} effective word(s) (${result.totalWords} raw, ${result.totalBytes} B)` : `${result.totalWords} word(s)`
    console.error(`docs-context failed: declared context ${basis} exceeds budget ${result.maxContextWords}`)
    return 1
  }
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`docs-context: ${error.message}\nRun with --help for usage.`)
    process.exitCode = 2
  } else throw error
}
