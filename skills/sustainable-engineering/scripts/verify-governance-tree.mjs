#!/usr/bin/env node
// sustainable-engineering v1.5.0
/**
 * verify-governance-tree: enforce structural repository governance invariants.
 *
 * Checks AGENTS.md/CLAUDE.md delegation (non-symlink @AGENTS.md and no verbatim root rules in
 * subtree files), live path/script/flag references in AGENTS.md and --check-refs targets,
 * postmortem naming/sections/guardrail links/inbound references, append-only directories
 * (duplicate sequence prefixes and merge-base freeze), bilingual Markdown structural and link-set
 * parity, direct dependency additions requiring Agent Notes, and mixed move/edit change faces.
 * Zero dependencies; Node.js >= 24.
 *
 * Exit codes: 0 ok, 1 violations found, 2 usage, config, or environment error.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const VERSION = '1.5.0'
const DEFAULT_EXCLUDES = ['**/skills/*/templates/**']
const HELP = `Usage: node verify-governance-tree.mjs [--root <dir>] [--exclude <glob>]... [--no-default-excludes]
         [--append-only <dir>]... [--postmortems <dir>] [--bilingual <fileA:fileB>]...
         [--check-refs <file-or-glob>... | --no-ref-check]
         [--base <git-ref> [--allow-frozen-change] [--no-dep-note-check]
          [--check-change-face [--min-move-similarity <1-100>]]]

Enforce structural governance checks across AGENTS.md/CLAUDE.md, live doc references, postmortems,
append-only directories, bilingual doc pairs, dependency-to-note coupling, and move/edit faces.

Options:
  --root <dir>                   Repository root (default: cwd).
  --exclude <glob>               Skip matching paths during AGENTS/CLAUDE and glob --check-refs
                                 scans (repeatable).
  --no-default-excludes          Also scan packaged skill templates
                                 (default skips: ${DEFAULT_EXCLUDES.join(', ')}).
  --append-only <dir>            Require unique sequence prefixes and, with --base, forbid edits
                                 or deletions of base files under <dir> (repeatable).
  --postmortems <dir>            Check postmortems under <dir> (auto-checks docs/postmortem if present).
  --bilingual <fileA:fileB>      Verify cross-links, H2 counts, and relative link-set parity
                                 between two Markdown files (repeatable).
  --check-refs <file-or-glob>    Scan additional Markdown files for stale path, glob, script, or
                                 flag references (repeatable; globs skip docs/postmortem/ and
                                 .agents/notes/).
  --no-ref-check                 Disable the default reference-rot scan on AGENTS.md files.
  --base <git-ref>               Compare against merge-base(<git-ref>, HEAD) for append-only,
                                 dependency-to-note coupling, and optional change-face checks.
  --allow-frozen-change          With --base, report append-only edits/deletions without failing.
  --no-dep-note-check            With --base, disable the direct-dependency-requires-note check.
  --check-change-face            With --base, reject renames below --min-move-similarity that alter
                                 non-import, non-blank lines.
  --min-move-similarity <1-100>  Git rename similarity threshold for --check-change-face (default: 95).
  --version                      Print the version.
  -h, --help                     Show this help.

Exit codes: 0 ok, 1 violations found, 2 usage, config, or environment error.`

const INDEX_FILE = /^index\.(?:md|markdown|json|ya?ml|txt)$/iu
const OTHER_MARKDOWN = /\.(?:markdown|mdown|mkdn|mkd|mdx)$/iu
const GUIDE_FILE = /^(?:README|AGENTS|CLAUDE)\.md$/u
const POSTMORTEM_FILE = /^(\d{4})-(\d{2})-(\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u
const REQUIRED_POSTMORTEM = ['Executive summary', 'Timeline', 'Root cause', 'Why the safety nets missed it', 'Guardrails added']
const PLACEHOLDER_ONLY = /^(?:[\s\-*+>:.()[\]#]|\d+\.|TODO|TBD|FIXME)*$/iu
const REF_EXTENSIONS = /\.(?:md|json|ya?ml|mjs|cjs|js|ts|tsx|py|go|rs)$/iu
const FENCE = /^\s{0,3}(`{3,}|~{3,})/u
const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/u
const GLOB_META = /[*?{}]/u
const SHELL_LANG = /^(?:sh|bash|zsh|shell|console)$/iu

class UsageError extends Error {}

function parsePositiveInt(value, flag, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new UsageError(`${flag} requires a positive integer, got ${value === undefined ? 'nothing' : value}`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed > max) {
    throw new UsageError(`${flag} must be between 1 and ${max}, got ${value}`)
  }
  return parsed
}

function validateRelPath(raw, flag) {
  if (!raw || isAbsolute(raw) || raw.startsWith('/') || raw.includes('\\')) {
    throw new UsageError(`${flag}: path must be a relative forward-slash path inside --root, got ${JSON.stringify(raw)}`)
  }
  const segments = raw.split('/')
  if (segments.includes('..')) throw new UsageError(`${flag}: path must stay inside --root, got ${JSON.stringify(raw)}`)
  const canonical = segments.filter(seg => seg.length > 0 && seg !== '.').join('/')
  if (!canonical) throw new UsageError(`${flag}: invalid path ${JSON.stringify(raw)}`)
  return canonical
}

function parseArgs(argv) {
  const options = {
    root: process.cwd(),
    exclude: [],
    defaultExcludes: true,
    appendOnly: [],
    postmortems: undefined,
    bilingual: [],
    checkRefs: [],
    noRefCheck: false,
    base: undefined,
    allowFrozenChange: false,
    depNoteCheck: true,
    checkChangeFace: false,
    minMoveSimilarity: 95,
    help: false,
    version: false,
  }
  let sawMinMove = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') options.help = true
    else if (arg === '--version') options.version = true
    else if (arg === '--no-default-excludes') options.defaultExcludes = false
    else if (arg === '--no-ref-check') options.noRefCheck = true
    else if (arg === '--allow-frozen-change') options.allowFrozenChange = true
    else if (arg === '--no-dep-note-check') options.depNoteCheck = false
    else if (arg === '--check-change-face') options.checkChangeFace = true
    else if (arg === '--min-move-similarity') {
      sawMinMove = true
      options.minMoveSimilarity = parsePositiveInt(argv[++i], '--min-move-similarity', 100)
    } else if (['--root', '--exclude', '--append-only', '--postmortems', '--bilingual', '--check-refs', '--base'].includes(arg)) {
      const value = argv[++i]
      if (value === undefined || value.startsWith('-')) {
        throw new UsageError(`${arg} requires a value${value?.startsWith('-') ? `, not an option: ${value}` : ''}`)
      }
      if (arg === '--root') options.root = value
      else if (arg === '--base') options.base = value
      else if (arg === '--exclude') options.exclude.push(value)
      else if (arg === '--append-only') options.appendOnly.push(validateRelPath(value, '--append-only'))
      else if (arg === '--postmortems') options.postmortems = validateRelPath(value, '--postmortems')
      else if (arg === '--check-refs') options.checkRefs.push(validateRelPath(value, '--check-refs'))
      else if (arg === '--bilingual') {
        const sepIdx = value.indexOf(':')
        if (sepIdx <= 0 || sepIdx === value.length - 1 || value.indexOf(':', sepIdx + 1) !== -1) {
          throw new UsageError(`--bilingual expects <fileA:fileB>, got ${JSON.stringify(value)}`)
        }
        options.bilingual.push([validateRelPath(value.slice(0, sepIdx), '--bilingual'), validateRelPath(value.slice(sepIdx + 1), '--bilingual')])
      }
    } else throw new UsageError(`unknown argument: ${arg}`)
  }
  if (options.help || options.version) return options
  if (options.noRefCheck && options.checkRefs.length > 0) throw new UsageError('--no-ref-check cannot be combined with --check-refs')
  if (options.allowFrozenChange && options.base === undefined) throw new UsageError('--allow-frozen-change only applies with --base')
  if (!options.depNoteCheck && options.base === undefined) throw new UsageError('--no-dep-note-check only applies with --base')
  if (options.checkChangeFace && options.base === undefined) throw new UsageError('--check-change-face only applies with --base')
  if (sawMinMove && !options.checkChangeFace) throw new UsageError('--min-move-similarity only applies with --check-change-face')
  return options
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

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (error.code === 'ENOENT') throw new UsageError('git is not installed or not on PATH')
    throw new UsageError(`git ${args[0]} failed: ${String(error.stderr || error.message).trim()}`)
  }
}

function resolveBase(root, ref) {
  if (ref.startsWith('-')) throw new UsageError(`--base must name a commit, not an option: ${ref}`)
  if (!isGitWorkTree(root)) throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
  let oid
  try {
    oid = execFileSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    throw new UsageError(`--base ${ref} does not name a commit (fetch it first, e.g. git fetch origin)`)
  }
  return git(root, ['merge-base', oid, 'HEAD']).trim()
}

function gitShow(root, rev, path) {
  try {
    execFileSync('git', ['cat-file', '-e', `${rev}:./${path}`], { cwd: root, stdio: ['ignore', 'ignore', 'ignore'] })
  } catch {
    return null
  }
  return git(root, ['show', `${rev}:./${path}`])
}

function listEntries(root) {
  if (isGitWorkTree(root)) {
    const output = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    return [...new Set(output.split('\0').filter(Boolean))].sort().filter(path => lstatSync(join(root, path), { throwIfNoEntry: false }) !== undefined)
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
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return files.sort()
}

function checkDate(year, month, day) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  const valid = date.getUTCFullYear() === Number(year)
    && date.getUTCMonth() === Number(month) - 1
    && date.getUTCDate() === Number(day)
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000
  return { valid, future: valid && date.getTime() > tomorrow }
}

function stripMarkdownNoise(text) {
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
  return out.join('\n').replace(/(`+)[^`\n][\s\S]*?\1/gu, match => match.replace(/[^\n]/gu, ' '))
}

function closingBracket(text, open) {
  let depth = 0
  for (let i = open; i < text.length && i < open + 4000; i++) {
    const char = text[i]
    if (char === '\\') i++
    else if (char === '[') depth++
    else if (char === ']' && --depth === 0) return i
    else if (char === '\n' && /^\n[ \t]*\n/u.test(text.slice(i, i + 80))) return -1
  }
  return -1
}

function skipSpace(text, i) {
  let newlines = 0
  while (i < text.length && /[ \t\n]/u.test(text[i])) {
    if (text[i] === '\n' && ++newlines > 1) return -1
    i++
  }
  return i
}

function inlineDestination(text, start) {
  let i = skipSpace(text, start)
  if (i === -1) return null
  let destination = ''
  if (text[i] === '<') {
    const close = text.indexOf('>', i)
    if (close === -1 || text.slice(i, close).includes('\n')) return null
    destination = text.slice(i + 1, close)
    i = close + 1
  } else {
    let depth = 0
    for (; i < text.length; i++) {
      const char = text[i]
      if (char === '\\' && i + 1 < text.length && /[!-/:-@[-`{-~]/u.test(text[i + 1])) {
        destination += text[++i]
        continue
      }
      if (/\s/u.test(char)) break
      if (char === '(') depth++
      else if (char === ')') {
        if (depth === 0) break
        depth--
      }
      destination += char
    }
    if (depth !== 0) return null
  }
  i = skipSpace(text, i)
  if (i === -1) return null
  const closer = { '"': '"', "'": "'", '(': ')' }[text[i]]
  if (closer && /\s/u.test(text[i - 1])) {
    const close = text.indexOf(closer, i + 1)
    if (close === -1) return null
    i = skipSpace(text, close + 1)
    if (i === -1) return null
  }
  return text[i] === ')' && destination !== '' ? destination : null
}

function extractLinks(visibleText) {
  const targets = []
  for (let i = 0; i < visibleText.length; i++) {
    if (visibleText[i] !== '[' || visibleText[i - 1] === '\\') continue
    const close = closingBracket(visibleText, i)
    if (close === -1 || visibleText[close + 1] !== '(') continue
    const target = inlineDestination(visibleText, close + 2)
    if (target !== null) targets.push(target)
  }
  for (const line of visibleText.split('\n')) {
    const definition = /^\s{0,3}\[([^\]^][^\]]*)\]:\s*(<[^>]*>|\S+)/u.exec(line)
    if (definition) targets.push(definition[2].replace(/^<|>$/gu, ''))
  }
  return targets
}

function resolveRelativeTarget(root, fromRel, target) {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('//')) return null
  const pathPart = target.split('#')[0].split('?')[0]
  if (pathPart === '') return null
  let decoded
  try {
    decoded = decodeURIComponent(pathPart)
  } catch {
    return null
  }
  const abs = decoded.startsWith('/') ? join(root, decoded) : resolve(dirname(join(root, fromRel)), decoded)
  return relative(root, abs).split(sep).join('/')
}

function stripCommentsAndTrim(text) {
  return text.replace(/<!--[\s\S]*?-->/gu, '').trim()
}

function extractBoldRules(text) {
  const rules = new Set()
  const lines = stripMarkdownNoise(text).split('\n')
  for (const line of lines) {
    if (/^\s*-\s+\*\*[^*]+\*\*/u.test(line)) {
      const normalized = line.trim().replace(/\s+/gu, ' ')
      if (normalized.length >= 25) rules.add(normalized)
    }
  }
  return rules
}

function checkAgentsTree(root, allEntries, excludeRegexes, errors) {
  const scoped = allEntries.filter(path => !excludeRegexes.some(re => re.test(path)))
  const agentsFiles = scoped.filter(path => path === 'AGENTS.md' || path.endsWith('/AGENTS.md'))
  const claudeFiles = scoped.filter(path => path === 'CLAUDE.md' || path.endsWith('/CLAUDE.md'))
  if (agentsFiles.length === 0) {
    throw new UsageError(`no AGENTS.md files found under ${root} after exclusions`)
  }
  const agentsSet = new Set(agentsFiles)
  let rootRules = new Set()
  if (agentsSet.has('AGENTS.md') && lstatSync(join(root, 'AGENTS.md'), { throwIfNoEntry: false })?.isFile()) {
    rootRules = extractBoldRules(readFileSync(join(root, 'AGENTS.md'), 'utf8'))
  }

  for (const path of agentsFiles) {
    const abs = join(root, path)
    const stat = lstatSync(abs, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) {
      errors.push(`${path}: AGENTS.md must be a regular file, not a symlink`)
      continue
    }
    const dir = dirname(path)
    const claudeRel = dir === '.' ? 'CLAUDE.md' : `${dir}/CLAUDE.md`
    const claudeAbs = join(root, claudeRel)
    const claudeStat = lstatSync(claudeAbs, { throwIfNoEntry: false })
    if (!claudeStat) {
      errors.push(`${path}: missing sibling ${claudeRel} containing @AGENTS.md`)
    } else if (claudeStat.isSymbolicLink()) {
      errors.push(`${claudeRel}: CLAUDE.md is a symlink; use a regular file containing @AGENTS.md`)
    } else {
      const content = stripCommentsAndTrim(readFileSync(claudeAbs, 'utf8'))
      if (content !== '@AGENTS.md') {
        errors.push(`${claudeRel}: expected "@AGENTS.md", found ${JSON.stringify(content.slice(0, 40))}`)
      }
    }
    if (path !== 'AGENTS.md' && stat?.isFile() && rootRules.size > 0) {
      const subRules = extractBoldRules(readFileSync(abs, 'utf8'))
      for (const rule of subRules) {
        if (rootRules.has(rule)) {
          errors.push(`${path}: repeats root AGENTS.md rule verbatim: "${rule.slice(0, 80)}"`)
        }
      }
    }
  }

  for (const path of claudeFiles) {
    const dir = dirname(path)
    const agentsRel = dir === '.' ? 'AGENTS.md' : `${dir}/AGENTS.md`
    if (!agentsSet.has(agentsRel)) {
      errors.push(`${path}: orphan CLAUDE.md without sibling ${agentsRel}`)
    }
  }
  return agentsFiles
}

function splitShellSegments(command) {
  const segments = []
  let current = ''
  let quote = null
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (quote) {
      if (char === '\\' && quote === '"' && i + 1 < command.length) {
        current += char + command[++i]
        continue
      }
      if (char === quote) quote = null
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
    } else if (char === '#' && (i === 0 || /\s/u.test(command[i - 1]))) {
      break
    } else if (char === ';' || char === '|') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      if (char === '|' && command[i + 1] === '|') i++
    } else if (char === '&' && command[i + 1] === '&') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      i++
    } else {
      current += char
    }
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

function tokenizeShell(segment) {
  const tokens = []
  let current = ''
  let quote = null
  let inToken = false
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i]
    if (quote) {
      if (char === '\\' && quote === '"' && i + 1 < segment.length) {
        current += segment[++i]
      } else if (char === quote) {
        quote = null
      } else {
        current += char
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      inToken = true
    } else if (char === '\\' && i + 1 < segment.length) {
      current += segment[++i]
      inToken = true
    } else if (/\s/u.test(char)) {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }
    } else {
      current += char
      inToken = true
    }
  }
  if (inToken) tokens.push(current)
  return tokens
}

function isInsideRoot(root, absPath) {
  const rel = relative(root, absPath)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

function stripJsComments(source) {
  let out = ''
  let quote = null
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    const n = source[i + 1]
    if (quote) {
      out += c
      if (c === '\\' && i + 1 < source.length) {
        out += source[++i]
        continue
      }
      if (c === quote) quote = null
      continue
    }
    if (c === '/' && n === '/') {
      out += '  '
      i++
      while (i + 1 < source.length && source[i + 1] !== '\n') {
        i++
        out += ' '
      }
      continue
    }
    if (c === '/' && n === '*') {
      out += '  '
      i += 2
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out += '  '
          i++
          break
        }
        out += source[i] === '\n' ? '\n' : ' '
        i++
      }
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    out += c
  }
  return out
}

function findBalancedBlock(source, openBraceIdx) {
  if (source[openBraceIdx] !== '{') return null
  let depth = 0
  let quote = null
  for (let i = openBraceIdx; i < source.length; i++) {
    const c = source[i]
    const n = source[i + 1]
    if (quote) {
      if (c === '\\' && i + 1 < source.length) {
        i++
        continue
      }
      if (c === quote) quote = null
      continue
    }
    if (c === '/' && n === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (c === '/' && n === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i++
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return source.slice(openBraceIdx, i + 1)
    }
  }
  return null
}

function extractTopLevelKeys(body) {
  const keys = []
  let hasSpread = false
  let depth = 0
  let quote = null
  let expectKey = true
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quote) {
      if (c === '\\' && i + 1 < body.length) {
        i++
        continue
      }
      if (c === quote) quote = null
      continue
    }
    if (/\s/u.test(c)) continue
    if (depth === 0 && expectKey) {
      if (body.startsWith('...', i)) {
        hasSpread = true
        expectKey = false
        i += 2
        continue
      }
      const strMatch = /^(?:'([^']+)'|"([^"]+)")\s*:/u.exec(body.slice(i))
      if (strMatch) {
        keys.push(strMatch[1] ?? strMatch[2])
        expectKey = false
        i += strMatch[0].length - 1
        continue
      }
      const idMatch = /^([A-Za-z_$][A-Za-z0-9_$-]*)\s*:/u.exec(body.slice(i))
      if (idMatch) {
        keys.push(idMatch[1])
        expectKey = false
        i += idMatch[0].length - 1
        continue
      }
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') depth = Math.max(0, depth - 1)
    else if (c === ',' && depth === 0) expectKey = true
  }
  return { keys, hasSpread }
}

function collectArgvFlags(code, flags) {
  for (const m of code.matchAll(/(?:process\.argv|argv|args)\.includes\(\s*(['"])(--[a-z0-9][a-z0-9-]*)\1\s*\)/gu)) flags.add(m[2])
  for (const m of code.matchAll(/(?:===|!==)\s*(['"])(--[a-z0-9][a-z0-9-]*)\1/gu)) flags.add(m[2])
  for (const m of code.matchAll(/(['"])(--[a-z0-9][a-z0-9-]*)\1\s*(?:===|!==)/gu)) flags.add(m[2])
  for (const m of code.matchAll(/\bcase\s+(['"])(--[a-z0-9][a-z0-9-]*)\1\s*:/gu)) flags.add(m[2])
  for (const m of code.matchAll(/\.startsWith\(\s*(['"])(--[a-z0-9][a-z0-9-]*)=?\1\s*\)/gu)) flags.add(m[2])
}

function analyzeScriptFlags(source) {
  const code = stripJsComments(source)
  const flags = new Set()

  const fnMatch = /(?:function\s+parseArgs\s*\([^)]*\)\s*\{|(?:const|let|var)\s+parseArgs\s*=\s*(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>\s*\{)/u.exec(code)
  if (fnMatch) {
    const braceIdx = fnMatch.index + fnMatch[0].length - 1
    const body = findBalancedBlock(code, braceIdx)
    if (body) {
      for (const m of body.matchAll(/(['"])(--[a-z0-9][a-z0-9-]*)=?\1/gu)) flags.add(m[2])
      const exhaustive = flags.size > 0 && /\b(?:unknown|UsageError|throw|process\.exit)\b/u.test(body)
      return { flags, exhaustive, reason: exhaustive ? 'parseArgs function' : 'non-exhaustive parseArgs function' }
    }
  }

  const utilMatch = /\bparseArgs\s*\(\s*\{/u.exec(code)
  if (utilMatch) {
    const braceIdx = utilMatch.index + utilMatch[0].length - 1
    const configBlock = findBalancedBlock(code, braceIdx)
    if (configBlock) {
      const inner = configBlock.slice(1, -1)
      let allowNegative = false
      let strictFalse = false
      let optionsIdx = -1
      let depth = 0
      let quote = null
      let expectKey = true
      for (let i = 0; i < inner.length; i++) {
        const c = inner[i]
        if (quote) {
          if (c === '\\' && i + 1 < inner.length) { i++; continue }
          if (c === quote) quote = null
          continue
        }
        if (/\s/u.test(c)) continue
        if (depth === 0 && expectKey) {
          const rest = inner.slice(i)
          if (/^allowNegative\s*:\s*true\b/u.test(rest)) allowNegative = true
          if (/^strict\s*:\s*false\b/u.test(rest)) strictFalse = true
          const optMatch = /^options\s*:/u.exec(rest)
          if (optMatch) {
            optionsIdx = i + optMatch[0].length
            while (optionsIdx < inner.length && /\s/u.test(inner[optionsIdx])) optionsIdx++
          }
          expectKey = false
        }
        if (c === "'" || c === '"' || c === '`') quote = c
        else if (c === '{' || c === '[' || c === '(') depth++
        else if (c === '}' || c === ']' || c === ')') depth = Math.max(0, depth - 1)
        else if (c === ',' && depth === 0) expectKey = true
      }
      collectArgvFlags(code, flags)
      if (optionsIdx === -1) return { flags, exhaustive: false, reason: 'parseArgs without options object' }
      if (inner[optionsIdx] !== '{') return { flags, exhaustive: false, reason: 'dynamic parseArgs options' }
      const optionsBlock = findBalancedBlock(inner, optionsIdx)
      if (!optionsBlock) return { flags, exhaustive: false, reason: 'unclosed parseArgs options' }
      const { keys, hasSpread } = extractTopLevelKeys(optionsBlock.slice(1, -1))
      for (const key of keys) {
        if (/^[a-z0-9][a-z0-9-]*$/iu.test(key)) {
          flags.add(`--${key}`)
          if (allowNegative) flags.add(`--no-${key}`)
        }
      }
      if (hasSpread) return { flags, exhaustive: false, reason: 'dynamic parseArgs options' }
      if (strictFalse) return { flags, exhaustive: false, reason: 'parseArgs strict: false' }
      return { flags, exhaustive: true, reason: 'util.parseArgs options' }
    }
  }

  if (/(?:from\s+|require\s*\(\s*)['"](?:commander|yargs|minimist|cac|meow|clipanion|mri|arg|sade)(?:\/[^'"]*)?['"]/u.test(code)) {
    return { flags, exhaustive: false, reason: 'external CLI parser' }
  }
  if (!/\bprocess\.argv\b/u.test(code)) {
    return { flags, exhaustive: false, reason: 'no static process.argv parser found' }
  }
  collectArgvFlags(code, flags)
  return { flags, exhaustive: false, reason: 'dynamic argv parsing' }
}

function checkInstructionRefs(root, allEntries, agentsFiles, extraSelectors, excludeRegexes, noRefCheck, errors, advisories = []) {
  if (noRefCheck) return
  const targets = new Set(agentsFiles.filter(path => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()))
  for (const selector of extraSelectors) {
    if (GLOB_META.test(selector)) {
      const regex = new RegExp(`^${globSource(selector)}$`, 'u')
      const matches = allEntries.filter(path => /\.md$/iu.test(path) && regex.test(path))
      if (matches.length === 0) {
        throw new UsageError(`--check-refs glob matched no Markdown files: ${selector}`)
      }
      for (const path of matches) {
        if (path.startsWith('docs/postmortem/') || path.startsWith('.agents/notes/') || excludeRegexes.some(re => re.test(path))) {
          continue
        }
        if (lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()) targets.add(path)
      }
    } else {
      const abs = resolve(root, selector)
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        throw new UsageError(`--check-refs file not found: ${selector}`)
      }
      targets.add(selector)
    }
  }

  const pkgScriptsCache = new Map()
  const scriptAnalysisCache = new Map()
  const findPackageScripts = (startDir) => {
    let dir = startDir
    while (isInsideRoot(root, dir)) {
      if (pkgScriptsCache.has(dir)) return pkgScriptsCache.get(dir)
      const pkgPath = join(dir, 'package.json')
      if (existsSync(pkgPath) && statSync(pkgPath).isFile()) {
        let scripts = null
        try {
          const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'))
          if (parsed && typeof parsed === 'object') {
            scripts = new Set(parsed.scripts && typeof parsed.scripts === 'object' ? Object.keys(parsed.scripts) : [])
          }
        } catch {
          scripts = null
        }
        pkgScriptsCache.set(dir, scripts)
        return scripts
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    pkgScriptsCache.set(startDir, null)
    return null
  }
  const getScriptFlagAnalysis = (abs) => {
    if (!scriptAnalysisCache.has(abs)) {
      scriptAnalysisCache.set(abs, analyzeScriptFlags(readFileSync(abs, 'utf8')))
    }
    return scriptAnalysisCache.get(abs)
  }
  const fileExistsAt = (abs) => {
    try {
      return isInsideRoot(root, abs) && existsSync(abs) && statSync(abs).isFile()
    } catch {
      return false
    }
  }
  const dirExistsAt = (abs) => {
    try {
      return isInsideRoot(root, abs) && existsSync(abs) && statSync(abs).isDirectory()
    } catch {
      return false
    }
  }
  const resolveFile = (fromDir, candidate, explicitCwd = false) => {
    const fromLocal = resolve(fromDir, candidate)
    if (fileExistsAt(fromLocal)) return { abs: fromLocal, rel: relative(root, fromLocal).split(sep).join('/') }
    if (!explicitCwd && fromDir !== root) {
      const fromRoot = resolve(root, candidate)
      if (fileExistsAt(fromRoot)) return { abs: fromRoot, rel: relative(root, fromRoot).split(sep).join('/') }
    }
    return null
  }
  const resolveDir = (fromDir, candidate) => {
    if (dirExistsAt(resolve(root, candidate))) return true
    if (dirExistsAt(resolve(fromDir, candidate))) return true
    return false
  }
  const globMatchesAny = (fromDir, candidate) => {
    let rootRe
    try {
      rootRe = new RegExp(`^${globSource(candidate)}$`, 'u')
    } catch {
      return null
    }
    if (allEntries.some(entry => rootRe.test(entry))) return true
    const fromDirRel = relative(root, fromDir).split(sep).join('/')
    if (fromDirRel && !fromDirRel.startsWith('..')) {
      try {
        const localRe = new RegExp(`^${globSource(`${fromDirRel}/${candidate}`)}$`, 'u')
        if (allEntries.some(entry => localRe.test(entry))) return true
      } catch {
        return null
      }
    }
    return false
  }

  const runtimeValueFlags = {
    node: new Set(['-r', '--require', '--import', '--loader', '--input-type', '--conditions', '-C']),
    python: new Set(['-W', '-X']),
    python3: new Set(['-W', '-X']),
    bash: new Set(['-o']),
    sh: new Set(['-o']),
  }
  const runtimeStopFlags = {
    node: new Set(['-e', '--eval', '-p', '--print']),
    python: new Set(['-c', '-m']),
    python3: new Set(['-c', '-m']),
    bash: new Set(['-c']),
    sh: new Set(['-c']),
  }
  const isConcretePath = tok => Boolean(tok)
    && !tok.startsWith('/')
    && !tok.startsWith('~')
    && !/[$<>{}*?'"`=]/u.test(tok)

  const checkCommandSegment = (mdFile, cwdState, lineNo, rawSegment) => {
    let segment = rawSegment.trim()
    let subshellPop = null
    if (segment.startsWith('(')) {
      subshellPop = { dir: cwdState.dir, explicit: cwdState.explicit }
      segment = segment.slice(1).trim()
    }
    let restoreAfter = false
    if (segment.endsWith(')') && !segment.includes('(')) {
      restoreAfter = true
      segment = segment.slice(0, -1).trim()
    }
    const finish = () => {
      if (restoreAfter && subshellPop) {
        cwdState.dir = subshellPop.dir
        cwdState.explicit = subshellPop.explicit
      }
    }

    let cleaned = segment.replace(/^\$\s+/u, '').trim()
    while (/^[A-Za-z_][A-Za-z0-9_]*=\S+\s+/u.test(cleaned)) {
      cleaned = cleaned.replace(/^[A-Za-z_][A-Za-z0-9_]*=\S+\s+/u, '')
    }
    const tokens = tokenizeShell(cleaned)
    if (tokens.length === 0) return finish()
    const cmd = tokens[0]
    if (cmd === 'cd') {
      let argIdx = 1
      while (argIdx < tokens.length && (tokens[argIdx] === '-P' || tokens[argIdx] === '-L')) argIdx++
      const target = tokens[argIdx]
      if (!target || target === '-' || !isConcretePath(target) || cwdState.dir === null) {
        if (target !== undefined) {
          advisories.push(`${mdFile}:${lineNo}: skipped cwd-relative command checks after dynamic cd "${target}"`)
        }
        cwdState.dir = null
        return finish()
      }
      const fromLocal = resolve(cwdState.dir, target)
      let nextDir = fromLocal
      if (!cwdState.explicit && !dirExistsAt(fromLocal) && cwdState.dir !== root) {
        const fromRoot = resolve(root, target)
        if (dirExistsAt(fromRoot)) nextDir = fromRoot
      }
      if (!dirExistsAt(nextDir)) {
        errors.push(`${mdFile}:${lineNo}: command cd targets missing directory "${target}"`)
        cwdState.dir = null
      } else {
        cwdState.dir = nextDir
        cwdState.explicit = true
      }
      return finish()
    }
    if (cwdState.dir === null) return finish()

    if ((cmd === 'npm' || cmd === 'pnpm' || cmd === 'yarn') && tokens[1] === 'run' && tokens[2]) {
      const scriptName = tokens[2]
      if (/^[A-Za-z0-9_:.-]+$/u.test(scriptName)) {
        const scripts = findPackageScripts(cwdState.dir)
        if (scripts !== null && !scripts.has(scriptName)) {
          errors.push(`${mdFile}:${lineNo}: command references missing package.json script "${scriptName}"`)
        }
      }
      return finish()
    }
    if (!Object.hasOwn(runtimeValueFlags, cmd)) return finish()
    const valueFlags = runtimeValueFlags[cmd]
    const stopFlags = runtimeStopFlags[cmd]
    let idx = 1
    let isNodeTest = false
    while (idx < tokens.length) {
      const tok = tokens[idx]
      if (tok === '--') {
        idx++
        break
      }
      if (!tok.startsWith('-')) break
      if (stopFlags.has(tok)) return finish()
      if (cmd === 'node' && tok === '--test') isNodeTest = true
      if (valueFlags.has(tok)) idx += 2
      else idx++
    }
    const scriptTok = tokens[idx]
    if (!isConcretePath(scriptTok) || !/\.(?:mjs|cjs|js|ts|py|sh)$/iu.test(scriptTok)) return finish()
    const resolved = resolveFile(cwdState.dir, scriptTok, cwdState.explicit)
    if (!resolved) {
      if (/(?:^|\/)ratchet-baseline\.mjs$/u.test(scriptTok)) {
        const govDir = resolve(cwdState.dir, dirname(scriptTok))
        const rootGovDir = resolve(root, dirname(scriptTok))
        const adoptedAt = dir => fileExistsAt(join(dir, 'ratchet.config.json')) || fileExistsAt(join(dir, 'ratchet.baseline.json'))
        if (!adoptedAt(govDir) && (cwdState.explicit || !adoptedAt(rootGovDir))) {
          advisories.push(`${mdFile}:${lineNo}: skipped optional unadopted script "${scriptTok}" (no ratchet config or baseline found)`)
          return finish()
        }
      }
      errors.push(`${mdFile}:${lineNo}: command references missing script "${scriptTok}"`)
      return finish()
    }
    if (cmd === 'node' && /\.(?:mjs|cjs|js|ts)$/iu.test(scriptTok) && !isNodeTest) {
      const analysis = getScriptFlagAnalysis(resolved.abs)
      for (const arg of tokens.slice(idx + 1)) {
        if (arg === '--') break
        const flagMatch = /^(--[a-z0-9][a-z0-9-]*)(?:=.*)?$/u.exec(arg)
        if (!flagMatch) continue
        if (analysis.flags.has(flagMatch[1])) continue
        if (analysis.exhaustive) {
          errors.push(`${mdFile}:${lineNo}: command passes unknown flag "${flagMatch[1]}" to ${resolved.rel}`)
        } else {
          advisories.push(`${mdFile}:${lineNo}: skipped static check for "${flagMatch[1]}" on ${resolved.rel} (${analysis.reason})`)
        }
      }
    }
    return finish()
  }

  const checkInlineSpan = (mdFile, fromDir, lineNo, rawSpan) => {
    const span = rawSpan.trim()
    if (!span) return
    if (/^(?:cd|node|npm\s+run|pnpm\s+run|yarn\s+run)\s+/u.test(span)) {
      const cwdState = { dir: fromDir, explicit: false }
      for (const seg of splitShellSegments(span)) {
        checkCommandSegment(mdFile, cwdState, lineNo, seg)
      }
      return
    }
    if (/\s/u.test(span)) return
    if (/[<>{}$\\|='"]/u.test(span) || span.includes('...') || /yyyy-mm-dd/iu.test(span)) return
    if (/^[@/\-#~]/u.test(span) || /^[a-z][a-z0-9+.-]*:/iu.test(span)) return
    const candidate = span.replace(/#[^\s]+$/u, '').replace(/:\d+(?::\d+)?$/u, '')
    if (!candidate || !candidate.includes('/')) return
    const firstSeg = candidate.split('/')[0]
    if (firstSeg.length > 1 && firstSeg.includes('.') && !firstSeg.startsWith('.')) return
    const segments = candidate.split('/').filter(seg => seg.length > 0 && seg !== '.')
    if (segments.length < 2) return
    if (candidate.startsWith('../') && !isInsideRoot(root, resolve(fromDir, candidate))) return
    if (candidate.endsWith('/')) {
      if (/[*?]/u.test(candidate)) return
      if (!resolveDir(fromDir, candidate)) {
        errors.push(`${mdFile}:${lineNo}: inline reference "${rawSpan}" points to missing directory "${candidate}"`)
      }
      return
    }
    const lastSeg = segments[segments.length - 1]
    if (!/\.[A-Za-z0-9]{1,10}$/u.test(lastSeg)) return
    if (/[*?]/u.test(candidate)) {
      const matched = globMatchesAny(fromDir, candidate)
      if (matched === false) {
        errors.push(`${mdFile}:${lineNo}: inline path glob "${rawSpan}" matches zero files`)
      }
      return
    }
    if (!resolveFile(fromDir, candidate)) {
      errors.push(`${mdFile}:${lineNo}: inline reference "${rawSpan}" points to missing path "${candidate}"`)
    }
  }

  for (const mdFile of [...targets].sort()) {
    const abs = join(root, mdFile)
    const fromDir = dirname(abs)
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/u)
    let frontMatterEnd = 0
    if (lines[0] === '---') {
      const close = lines.findIndex((line, index) => index > 0 && (line === '---' || line === '...'))
      if (close !== -1) frontMatterEnd = close + 1
    }
    let fence = null
    let isShellFence = false
    let cwdState = { dir: fromDir, explicit: false }
    let inComment = false
    let pendingCmd = ''
    let pendingLineNo = 0
    let inIndented = false
    let inList = false
    let previousBlank = true

    const flushCommand = () => {
      if (!pendingCmd.trim()) return
      for (const seg of splitShellSegments(pendingCmd)) {
        checkCommandSegment(mdFile, cwdState, pendingLineNo, seg)
      }
      pendingCmd = ''
      pendingLineNo = 0
    }

    for (let idx = frontMatterEnd; idx < lines.length; idx++) {
      const line = lines[idx]
      const lineNo = idx + 1
      if (fence) {
        const closeMatch = FENCE.exec(line)
        if (closeMatch && closeMatch[1][0] === fence[0] && closeMatch[1].length >= fence.length && line.trim() === closeMatch[1]) {
          if (isShellFence) flushCommand()
          fence = null
          isShellFence = false
          cwdState = { dir: fromDir, explicit: false }
        } else if (isShellFence) {
          if (!pendingCmd) pendingLineNo = lineNo
          if (/\\\s*$/u.test(line)) {
            pendingCmd += `${line.replace(/\\\s*$/u, ' ')}`
          } else {
            pendingCmd += line
            flushCommand()
          }
        }
        continue
      }
      if (!inComment) {
        const blank = line.trim() === ''
        const indented = !blank && /^(?: {4}|\t)/u.test(line)
        if (inIndented) {
          if (indented || blank) {
            previousBlank = blank
            continue
          }
          inIndented = false
        } else if (indented && previousBlank && !inList) {
          inIndented = true
          previousBlank = false
          continue
        }
        const openMatch = FENCE.exec(line)
        if (openMatch) {
          fence = openMatch[1]
          const info = line.slice(openMatch[0].length).trim().split(/\s+/u)[0] ?? ''
          isShellFence = SHELL_LANG.test(info)
          cwdState = { dir: fromDir, explicit: false }
          previousBlank = false
          continue
        }
      }
      let visible = ''
      let rest = line
      while (rest.length > 0) {
        if (inComment) {
          const end = rest.indexOf('-->')
          if (end === -1) break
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
          inComment = true
        }
      }
      for (const match of visible.matchAll(/(`+)([^`\n]+?)\1/gu)) {
        checkInlineSpan(mdFile, fromDir, lineNo, match[2])
      }
      if (visible.trim() === '') previousBlank = true
      else {
        if (LIST_ITEM.test(visible)) inList = true
        else if (!/^\s/u.test(visible)) inList = false
        previousBlank = false
      }
    }
    if (isShellFence) flushCommand()
  }
}

function checkPostmortems(root, pmRel, allEntries, errors) {
  const pmAbs = resolve(root, pmRel)
  if (!existsSync(pmAbs) || !statSync(pmAbs).isDirectory()) {
    throw new UsageError(`postmortems directory not found: ${pmRel}`)
  }
  const nonPmFiles = allEntries.filter(path => !path.startsWith(`${pmRel}/`) && REF_EXTENSIONS.test(path))
  const nonPmContents = nonPmFiles
    .filter(path => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile())
    .map(path => ({ path, text: readFileSync(join(root, path), 'utf8') }))

  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = relative(root, full).split(sep).join('/')
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory()) {
        errors.push(`${rel}: nested directories are not allowed under ${pmRel}/`)
        continue
      }
      if (INDEX_FILE.test(entry.name)) {
        errors.push(`${rel}: centralized index files are banned under ${pmRel}/`)
        continue
      }
      if (GUIDE_FILE.test(entry.name)) continue
      if (OTHER_MARKDOWN.test(entry.name)) {
        errors.push(`${rel}: postmortems use the .md extension`)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      const match = POSTMORTEM_FILE.exec(entry.name)
      if (!match) {
        errors.push(`${rel}: filename must be yyyy-mm-dd-kebab-slug.md`)
        continue
      }
      const date = checkDate(match[1], match[2], match[3])
      if (!date.valid) errors.push(`${rel}: ${match[1]}-${match[2]}-${match[3]} is not a real date`)
      else if (date.future) errors.push(`${rel}: date ${match[1]}-${match[2]}-${match[3]} is in the future`)

      const text = readFileSync(full, 'utf8')
      const visible = stripMarkdownNoise(text)
      const visibleLines = visible.split('\n')
      const headings = []
      visibleLines.forEach((line, idx) => {
        const h = /^##\s+(.*?)\s*$/u.exec(line)
        if (h) headings.push({ title: h[1], line: idx })
      })
      const headingMap = new Map(headings.map((h, i) => [h.title, { ...h, nextLine: headings[i + 1]?.line ?? visibleLines.length }]))
      for (const req of REQUIRED_POSTMORTEM) {
        const sec = headingMap.get(req)
        if (!sec) {
          errors.push(`${rel}: missing required section "## ${req}"`)
          continue
        }
        const body = visibleLines.slice(sec.line + 1, sec.nextLine).join('\n').trim()
        if (!body || PLACEHOLDER_ONLY.test(body)) {
          errors.push(`${rel}: "## ${req}" is empty or placeholder-only`)
        }
      }
      const guardrails = headingMap.get('Guardrails added')
      if (guardrails) {
        const sectionText = visibleLines.slice(guardrails.line + 1, guardrails.nextLine).join('\n')
        const rawLinks = extractLinks(sectionText)
        let validExternal = 0
        for (const rawTarget of rawLinks) {
          if (/^[a-z][a-z0-9+.-]*:/iu.test(rawTarget) || rawTarget.startsWith('//') || rawTarget.startsWith('#')) continue
          const targetRel = resolveRelativeTarget(root, rel, rawTarget)
          if (targetRel === null) continue
          const targetAbs = resolve(root, targetRel)
          if (!existsSync(targetAbs)) {
            errors.push(`${rel}: guardrail link "${rawTarget}" does not exist (${targetRel})`)
          } else if (!targetRel.startsWith(`${pmRel}/`) && targetRel !== pmRel) {
            validExternal++
          }
        }
        if (validExternal === 0) {
          errors.push(`${rel}: "## Guardrails added" must link to at least one existing test, rule, or gate outside ${pmRel}/`)
        }
      }
      const hasInbound = nonPmContents.some(({ text: content }) => content.includes(rel) || content.includes(entry.name))
      if (!hasInbound) {
        errors.push(`${rel}: no inbound reference found outside ${pmRel}/ (link it from AGENTS.md, docs/, or a test)`)
      }
    }
  }
  walk(pmAbs)
}

function checkAppendOnlyDir(root, dirRel, mergeBase, baseRef, allowFrozenChange, errors, waived) {
  const abs = resolve(root, dirRel)
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new UsageError(`--append-only directory not found: ${dirRel}`)
  }
  const walk = (dir) => {
    const prefixes = new Map()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      const m = /^(\d+)[_.-]/u.exec(entry.name)
      if (!m) continue
      const key = m[1].replace(/^0+(?=\d)/u, '')
      const list = prefixes.get(key) ?? []
      list.push(relative(root, full).split(sep).join('/'))
      prefixes.set(key, list)
    }
    for (const [key, files] of prefixes) {
      if (files.length > 1) {
        errors.push(`${dirRel}: duplicate sequence prefix ${key}: ${files.sort().join(', ')}`)
      }
    }
  }
  walk(abs)

  if (mergeBase !== undefined) {
    const fields = git(root, ['diff', '--name-status', '--no-renames', '--no-ext-diff', '--relative', '-z', mergeBase, '--', dirRel]).split('\0')
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [status, path] = [fields[i], fields[i + 1]]
      if (status === 'A') continue
      if (allowFrozenChange) waived.push(`${status} ${path} (append-only under ${dirRel})`)
      else errors.push(`${path}: append-only directory ${dirRel} forbids ${status === 'D' ? 'deleting' : 'modifying'} files present at ${baseRef}`)
    }
  }
}

function checkBilingualPair(root, fileA, fileB, errors) {
  for (const file of [fileA, fileB]) {
    if (!existsSync(resolve(root, file)) || !statSync(resolve(root, file)).isFile()) {
      throw new UsageError(`--bilingual file not found: ${file}`)
    }
  }
  const inspect = (rel) => {
    const visible = stripMarkdownNoise(readFileSync(join(root, rel), 'utf8'))
    const h2Count = visible.split('\n').filter(line => /^\s{0,3}##\s+/u.test(line)).length
    const resolved = extractLinks(visible)
      .map(target => resolveRelativeTarget(root, rel, target))
      .filter(Boolean)
    return { h2Count, targets: new Set(resolved) }
  }
  const a = inspect(fileA)
  const b = inspect(fileB)
  if (!a.targets.has(fileB)) errors.push(`${fileA}: missing link to bilingual counterpart ${fileB}`)
  if (!b.targets.has(fileA)) errors.push(`${fileB}: missing link to bilingual counterpart ${fileA}`)
  if (a.h2Count !== b.h2Count) {
    errors.push(`bilingual H2 heading count mismatch: ${fileA} has ${a.h2Count}, ${fileB} has ${b.h2Count}`)
  }
  const dropPair = set => [...set].filter(item => item !== fileA && item !== fileB).sort()
  const onlyA = dropPair(a.targets).filter(item => !b.targets.has(item))
  const onlyB = dropPair(b.targets).filter(item => !a.targets.has(item))
  if (onlyA.length > 0) errors.push(`bilingual link mismatch: only in ${fileA}: ${onlyA.join(', ')}`)
  if (onlyB.length > 0) errors.push(`bilingual link mismatch: only in ${fileB}: ${onlyB.join(', ')}`)
}

function normalizePkgName(name) {
  return name.trim().toLowerCase().replace(/[-_.]+/gu, '-')
}

function parseDirectDeps(filePath, text) {
  const base = filePath.split('/').pop()
  const deps = new Set()
  if (base === 'package.json') {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return deps
    }
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      if (parsed && typeof parsed[section] === 'object' && parsed[section] !== null) {
        for (const name of Object.keys(parsed[section])) deps.add(name)
      }
    }
  } else if (base === 'Cargo.toml') {
    let section = ''
    for (const line of text.split(/\r?\n/u)) {
      const stripped = line.replace(/#.*$/u, '').trim()
      if (!stripped) continue
      const header = /^\[([^\]]+)\]$/u.exec(stripped)
      if (header) {
        section = header[1].trim()
        continue
      }
      if (section === 'dependencies' || section === 'workspace.dependencies') {
        const kv = /^([A-Za-z0-9_-]+)\s*=/u.exec(stripped)
        if (kv) deps.add(kv[1])
      }
    }
  } else if (base === 'go.mod') {
    let inRequire = false
    for (const line of text.split(/\r?\n/u)) {
      if (/\/\/\s*indirect\b/u.test(line)) continue
      const stripped = line.replace(/\/\/.*$/u, '').trim()
      if (!stripped) continue
      if (inRequire) {
        if (stripped === ')') {
          inRequire = false
          continue
        }
        const m = /^(\S+)\s+v/u.exec(stripped)
        if (m) deps.add(m[1])
      } else if (/^require\s*\($/u.test(stripped)) {
        inRequire = true
      } else {
        const m = /^require\s+(\S+)\s+v/u.exec(stripped)
        if (m) deps.add(m[1])
      }
    }
  } else if (base === 'pyproject.toml') {
    let section = ''
    let inDepsArray = false
    for (const line of text.split(/\r?\n/u)) {
      const stripped = line.replace(/#.*$/u, '').trim()
      if (!stripped) continue
      const header = /^\[([^\]]+)\]$/u.exec(stripped)
      if (header) {
        section = header[1].trim()
        inDepsArray = false
        continue
      }
      if (section === 'project') {
        if (/^dependencies\s*=\s*\[/u.test(stripped)) {
          inDepsArray = !stripped.includes(']')
          for (const m of stripped.matchAll(/["']([A-Za-z0-9_.-]+)/gu)) deps.add(normalizePkgName(m[1]))
        } else if (inDepsArray) {
          for (const m of stripped.matchAll(/["']([A-Za-z0-9_.-]+)/gu)) deps.add(normalizePkgName(m[1]))
          if (stripped.includes(']')) inDepsArray = false
        }
      } else if (section === 'tool.poetry.dependencies') {
        const kv = /^([A-Za-z0-9_.-]+)\s*=/u.exec(stripped)
        if (kv && normalizePkgName(kv[1]) !== 'python') deps.add(normalizePkgName(kv[1]))
      }
    }
  }
  return deps
}

const DEP_MANIFEST = /(?:^|\/)(?:package\.json|Cargo\.toml|go\.mod|pyproject\.toml)$/u

function collectChangedPaths(root, mergeBase) {
  const fields = git(root, ['diff', '--name-status', '-M', '--no-ext-diff', '--relative', '-z', mergeBase, '--']).split('\0')
  const changed = []
  const renames = []
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i]
    if (/^[RC]/u.test(status)) {
      const oldPath = fields[i + 1]
      const newPath = fields[i + 2]
      changed.push(oldPath, newPath)
      if (status.startsWith('R')) renames.push({ score: Number(status.slice(1)), oldPath, newPath })
      i += 3
    } else {
      changed.push(fields[i + 1])
      i += 2
    }
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  for (const path of untracked) changed.push(path)
  return { changed: [...new Set(changed)].sort(), renames }
}

function checkDepNoteCoupling(root, mergeBase, changed, baseRef, errors) {
  const manifests = changed.filter(path => DEP_MANIFEST.test(path))
  if (manifests.length === 0) return
  const addedDeps = []
  for (const manifest of manifests) {
    const abs = resolve(root, manifest)
    if (!existsSync(abs) || !statSync(abs).isFile()) continue
    const beforeText = gitShow(root, mergeBase, manifest) ?? ''
    const beforeDeps = parseDirectDeps(manifest, beforeText)
    const afterDeps = parseDirectDeps(manifest, readFileSync(abs, 'utf8'))
    for (const dep of afterDeps) {
      if (!beforeDeps.has(dep)) addedDeps.push(`${manifest}: ${dep}`)
    }
  }
  if (addedDeps.length === 0) return
  const hasNoteChange = changed.some(path =>
    (path.startsWith('.agents/notes/proposed/') || path.startsWith('.agents/notes/implemented/'))
    && path.endsWith('.md'),
  )
  if (!hasNoteChange) {
    errors.push(`new direct dependency added since ${baseRef} without an Agent Note under .agents/notes/{proposed,implemented}/: ${addedDeps.sort().join(', ')}`)
  }
}

const IMPORT_LINE = /^(?:import\b|export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\b|from\s+\S+\s+import\b|package\s+\w+|use\s+[^;]+;|mod\s+\w+;|(?:const|let|var)\s+[^=]+=\s*require\()/u

function logicLines(text) {
  const counts = new Map()
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim()
    if (!line || IMPORT_LINE.test(line)) continue
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  return counts
}

function checkChangeFace(root, mergeBase, renames, minSimilarity, errors) {
  for (const { score, oldPath, newPath } of renames) {
    if (score >= minSimilarity) continue
    const oldText = gitShow(root, mergeBase, oldPath)
    const newAbs = resolve(root, newPath)
    if (oldText === null || !existsSync(newAbs) || !statSync(newAbs).isFile()) continue
    const before = logicLines(oldText)
    const after = logicLines(readFileSync(newAbs, 'utf8'))
    let diffCount = 0
    const allKeys = new Set([...before.keys(), ...after.keys()])
    for (const key of allKeys) {
      diffCount += Math.abs((before.get(key) ?? 0) - (after.get(key) ?? 0))
    }
    if (diffCount > 0) {
      errors.push(`mixed change face: ${oldPath} -> ${newPath} (similarity R${String(score).padStart(3, '0')} < ${minSimilarity}) alters ${diffCount} non-import line(s); land the move separately from behavior edits`)
    }
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`verify-governance-tree (sustainable-engineering) ${VERSION}`)
    return 0
  }
  const root = resolve(options.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`root is not a directory: ${options.root}`)

  const excludes = [...(options.defaultExcludes ? DEFAULT_EXCLUDES : []), ...options.exclude]
    .map(glob => new RegExp(`^${globSource(glob)}$`, 'u'))
  const allEntries = listEntries(root)
  const errors = []
  const advisories = []
  const waived = []

  const agentsFiles = checkAgentsTree(root, allEntries, excludes, errors)
  checkInstructionRefs(root, allEntries, agentsFiles, options.checkRefs, excludes, options.noRefCheck, errors, advisories)

  const defaultPm = 'docs/postmortem'
  if (options.postmortems !== undefined) {
    checkPostmortems(root, options.postmortems, allEntries, errors)
  } else if (existsSync(resolve(root, defaultPm)) && statSync(resolve(root, defaultPm)).isDirectory()) {
    checkPostmortems(root, defaultPm, allEntries, errors)
  }

  for (const [fileA, fileB] of options.bilingual) {
    checkBilingualPair(root, fileA, fileB, errors)
  }

  const mergeBase = options.base === undefined ? undefined : resolveBase(root, options.base)
  for (const dirRel of options.appendOnly) {
    checkAppendOnlyDir(root, dirRel, mergeBase, options.base, options.allowFrozenChange, errors, waived)
  }

  if (mergeBase !== undefined) {
    const { changed, renames } = collectChangedPaths(root, mergeBase)
    if (options.depNoteCheck) checkDepNoteCoupling(root, mergeBase, changed, options.base, errors)
    if (options.checkChangeFace) checkChangeFace(root, mergeBase, renames, options.minMoveSimilarity, errors)
  }

  if (waived.length > 0) {
    console.log('verify-governance-tree: frozen changes allowed by --allow-frozen-change (justify them in the pull request):')
    for (const item of waived) console.log(`  ${item}`)
  }
  if (advisories.length > 0) {
    console.warn(`verify-governance-tree advisory (${advisories.length}):`)
    for (const item of advisories) console.warn(`  ${item}`)
  }
  if (errors.length > 0) {
    console.error(`verify-governance-tree failed (${errors.length} problem(s)):`)
    for (const err of errors) console.error(`  ${err}`)
    return 1
  }
  console.log('verify-governance-tree: all configured governance tree checks passed.')
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`verify-governance-tree: ${error.message}\nRun with --help for usage.`)
    process.exitCode = 2
  } else throw error
}
