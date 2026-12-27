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
import { parseArgs } from 'node:util'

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

function readCliOptions(argv) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      tokens: true,
      options: {
        root: { type: 'string' },
        exclude: { type: 'string', multiple: true },
        'no-default-excludes': { type: 'boolean' },
        'append-only': { type: 'string', multiple: true },
        postmortems: { type: 'string' },
        bilingual: { type: 'string', multiple: true },
        'check-refs': { type: 'string', multiple: true },
        'no-ref-check': { type: 'boolean' },
        base: { type: 'string' },
        'allow-frozen-change': { type: 'boolean' },
        'no-dep-note-check': { type: 'boolean' },
        'check-change-face': { type: 'boolean' },
        'min-move-similarity': { type: 'string' },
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
  for (const tok of parsed.tokens) {
    if (tok.kind !== 'option') throw new UsageError(`unknown argument: ${tok.value ?? '--'}`)
    if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'no-default-excludes') options.defaultExcludes = false
    else if (tok.name === 'no-ref-check') options.noRefCheck = true
    else if (tok.name === 'allow-frozen-change') options.allowFrozenChange = true
    else if (tok.name === 'no-dep-note-check') options.depNoteCheck = false
    else if (tok.name === 'check-change-face') options.checkChangeFace = true
    else if (tok.name === 'min-move-similarity') {
      sawMinMove = true
      options.minMoveSimilarity = parsePositiveInt(tok.value, '--min-move-similarity', 100)
    } else {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} requires a value, not an option: ${tok.value}`)
      if (tok.name === 'root') options.root = tok.value
      else if (tok.name === 'base') options.base = tok.value
      else if (tok.name === 'exclude') options.exclude.push(tok.value)
      else if (tok.name === 'append-only') options.appendOnly.push(validateRelPath(tok.value, '--append-only'))
      else if (tok.name === 'postmortems') options.postmortems = validateRelPath(tok.value, '--postmortems')
      else if (tok.name === 'check-refs') options.checkRefs.push(validateRelPath(tok.value, '--check-refs'))
      else if (tok.name === 'bilingual') {
        const sepIdx = tok.value.indexOf(':')
        if (sepIdx <= 0 || sepIdx === tok.value.length - 1 || tok.value.indexOf(':', sepIdx + 1) !== -1) {
          throw new UsageError(`--bilingual expects <fileA:fileB>, got ${JSON.stringify(tok.value)}`)
        }
        options.bilingual.push([validateRelPath(tok.value.slice(0, sepIdx), '--bilingual'), validateRelPath(tok.value.slice(sepIdx + 1), '--bilingual')])
      }
    }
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
  let subDepth = 0
  let prevOp = null
  const push = (nextOp) => {
    const text = current.trim()
    if (text) segments.push({ text, prevOp, nextOp })
    current = ''
    prevOp = nextOp
  }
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
    if (char === '\\' && i + 1 < command.length) {
      current += char + command[++i]
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
      current += char
    } else if (char === '$' && command[i + 1] === '(') {
      subDepth++
      current += '$('
      i++
    } else if (char === '(' && subDepth > 0) {
      subDepth++
      current += char
    } else if (char === ')' && subDepth > 0) {
      subDepth--
      current += char
    } else if (subDepth > 0) {
      current += char
    } else if (char === '#' && (i === 0 || /\s/u.test(command[i - 1]))) {
      break
    } else if (char === ';') {
      push(';')
    } else if (char === '|') {
      if (command[i + 1] === '|') {
        push('||')
        i++
      } else {
        push('|')
      }
    } else if (char === '&') {
      if (command[i + 1] === '&') {
        push('&&')
        i++
      } else if (command[i - 1] !== '>' && command[i - 1] !== '<' && command[i + 1] !== '>') {
        push('&')
      } else {
        current += char
      }
    } else {
      current += char
    }
  }
  push(null)
  return segments
}

function tokenizeShell(segment) {
  const tokens = []
  let current = ''
  let quote = null
  let subDepth = 0
  let inToken = false
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i]
    if (quote) {
      if (char === '\\' && quote !== "'" && i + 1 < segment.length) {
        current += segment[++i]
      } else if (char === quote) {
        quote = null
        if (subDepth > 0 || char === '`') current += char
      } else {
        current += char
      }
      continue
    }
    if (char === '$' && segment[i + 1] === '(') {
      subDepth++
      current += '$('
      inToken = true
      i++
    } else if (subDepth > 0 && char === '(') {
      subDepth++
      current += char
      inToken = true
    } else if (subDepth > 0 && char === ')') {
      subDepth--
      current += char
      inToken = true
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
      inToken = true
      if (subDepth > 0 || char === '`') current += char
    } else if (char === '\\' && i + 1 < segment.length) {
      current += segment[++i]
      inToken = true
    } else if (subDepth === 0 && /\s/u.test(char)) {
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

function scanJsSource(source, maskLiterals = false) {
  let out = ''
  let quote = null
  let prevSignificant = ''
  let prevWord = ''
  const regexPrefixes = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '+', '-', '*', '/', '%', '^', '~', '<', '>'])
  const regexKeywords = new Set(['return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete', 'new', 'yield', 'await', 'of', 'else', 'do'])
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    const n = source[i + 1]
    if (quote) {
      if (c === '\\' && i + 1 < source.length) {
        const next = source[++i]
        out += maskLiterals ? (next === '\n' ? ' \n' : '  ') : (c + next)
        continue
      }
      if (c === quote) quote = null
      out += maskLiterals ? (c === '\n' ? '\n' : ' ') : c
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
    if (c === "'" || c === '"' || c === '`') {
      quote = c
      out += maskLiterals ? ' ' : c
      prevSignificant = c
      prevWord = ''
      continue
    }
    if (c === '/' && (regexPrefixes.has(prevSignificant) || regexKeywords.has(prevWord))) {
      let inClass = false
      let j = i + 1
      let closed = false
      while (j < source.length && source[j] !== '\n') {
        if (source[j] === '\\' && j + 1 < source.length) {
          j += 2
          continue
        }
        if (source[j] === '[') inClass = true
        else if (source[j] === ']') inClass = false
        else if (source[j] === '/' && !inClass) {
          closed = true
          break
        }
        j++
      }
      if (closed) {
        out += maskLiterals ? ' '.repeat(j - i + 1) : source.slice(i, j + 1)
        i = j
        prevSignificant = '/'
        prevWord = ''
        continue
      }
    }
    out += c
    if (/[A-Za-z0-9_$]/u.test(c)) {
      if (/[A-Za-z0-9_$]/u.test(prevSignificant)) prevWord += c
      else prevWord = c
      prevSignificant = c
    } else if (!/\s/u.test(c)) {
      prevSignificant = c
      prevWord = ''
    }
  }
  return out
}

function stripJsComments(source) {
  return scanJsSource(source, false)
}

function maskJsNonCode(code) {
  return scanJsSource(code, true)
}

function findBalancedDelim(source, openIdx, openChar = '{', closeChar = '}') {
  if (source[openIdx] !== openChar) return null
  let depth = 0
  let quote = null
  for (let i = openIdx; i < source.length; i++) {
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
    if (c === openChar) depth++
    else if (c === closeChar) {
      depth--
      if (depth === 0) return source.slice(openIdx, i + 1)
    }
  }
  return null
}

function parseStaticObjectEntries(objBlock) {
  const inner = objBlock.slice(1, -1)
  const parts = []
  let start = 0
  let depth = 0
  let quote = null
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (quote) {
      if (c === '\\' && i + 1 < inner.length) {
        i++
        continue
      }
      if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c
    } else if (c === '{' || c === '[' || c === '(') {
      depth++
    } else if (c === '}' || c === ']' || c === ')') {
      depth = Math.max(0, depth - 1)
    } else if (c === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(inner.slice(start).trim())
  const entries = new Map()
  for (const part of parts) {
    if (!part) continue
    if (part.startsWith('...') || part.startsWith('[')) {
      return { ok: false, reason: 'non-static object property' }
    }
    const match = /^(?:'([^'\\]+)'|"([^"\\]+)"|([A-Za-z_$][A-Za-z0-9_$]*))\s*:\s*([\s\S]+)$/u.exec(part)
    if (!match) return { ok: false, reason: 'non-static object property' }
    const key = match[1] ?? match[2] ?? match[3]
    if (entries.has(key)) return { ok: false, reason: 'duplicate object property' }
    entries.set(key, match[4].trim())
  }
  return { ok: true, entries }
}

function findUtilParseArgsCallees(code) {
  const bare = new Set()
  const namespaces = new Set()
  for (const m of code.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*(['"])(?:node:)?util\2/gu)) {
    for (const part of m[1].split(',')) {
      const item = part.trim().replace(/^type\s+/u, '')
      const named = /^parseArgs(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/u.exec(item)
      if (named) bare.add(named[1] ?? 'parseArgs')
    }
  }
  for (const m of code.matchAll(/\bimport\s+(?:\*\s+as\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:,\s*\{([^}]*)\})?\s*from\s*(['"])(?:node:)?util\3/gu)) {
    namespaces.add(m[1])
    if (m[2]) {
      for (const part of m[2].split(',')) {
        const named = /^parseArgs(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/u.exec(part.trim())
        if (named) bare.add(named[1] ?? 'parseArgs')
      }
    }
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*(['"])(?:node:)?util\2\s*\)/gu)) {
    for (const part of m[1].split(',')) {
      const named = /^parseArgs(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?$/u.exec(part.trim())
      if (named) bare.add(named[1] ?? 'parseArgs')
    }
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\(\s*(['"])(?:node:)?util\2\s*\)/gu)) {
    namespaces.add(m[1])
  }
  return { bare, namespaces }
}

function isExclusiveCliParseArgs(code, masked, callOpenParenIdx, parenBlock, argsRaw) {
  if (/\bimport\s*\{[^}]*\bargv\b[^}]*\}\s*from\s*(['"])(?:node:)?process\1/u.test(code)) return false
  if (/\brequire\s*\(\s*(['"])(?:node:)?process\1\s*\)\s*\.\s*argv\b/u.test(code)) return false
  if (/\{[^}]*\bargv\b[^}]*\}\s*=\s*(?:process\b|require\s*\(\s*(['"])(?:node:)?process\1\s*\))/u.test(code)) return false
  if (/\bprocess\s*\[\s*['"`]argv['"`]\s*\]/u.test(code)) return false

  const blankRange = (str, start, end) => `${str.slice(0, start)}${' '.repeat(end - start)}${str.slice(end)}`
  const callEnd = callOpenParenIdx + parenBlock.length
  const withoutParseArgs = blankRange(masked, callOpenParenIdx, callEnd)
  const hasProcessArgv = str => /\bprocess\s*\.\s*argv\b/u.test(str)
  const isRawSliceExpr = str => /^process\s*\.\s*argv\s*\.\s*slice\s*\(\s*2\s*\)$/u.test(str.trim())

  if (argsRaw === undefined || isRawSliceExpr(argsRaw)) {
    return !hasProcessArgv(withoutParseArgs)
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(argsRaw)) return false

  const escapedIdent = argsRaw.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const identRe = new RegExp(`(?<![A-Za-z0-9_$.])${escapedIdent}(?![A-Za-z0-9_$])`, 'u')

  const declRe = new RegExp(`\\b(?:const|let|var)\\s+${escapedIdent}\\s*=\\s*process\\s*\\.\\s*argv\\s*\\.\\s*slice\\s*\\(\\s*2\\s*\\)[ \\t]*(?:;|(?:\\r?\\n|$)(?!\\s*[.[(?|&+]))`, 'gu')
  const decls = [...withoutParseArgs.matchAll(declRe)]
  if (decls.length === 1) {
    const rest = blankRange(withoutParseArgs, decls[0].index, decls[0].index + decls[0][0].length)
    if (!hasProcessArgv(rest) && !identRe.test(rest)) return true
  }

  const fnRe = new RegExp(`\\bfunction\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\(\\s*${escapedIdent}\\s*\\)\\s*\\{`, 'gu')
  for (const fm of code.matchAll(fnRe)) {
    const braceIdx = fm.index + fm[0].length - 1
    const fnBody = findBalancedDelim(masked, braceIdx, '{', '}')
    if (!fnBody || !(braceIdx < callOpenParenIdx && callEnd <= braceIdx + fnBody.length)) continue
    if (identRe.test(withoutParseArgs.slice(braceIdx, braceIdx + fnBody.length))) return false
    let afterHeader = blankRange(withoutParseArgs, fm.index, braceIdx)
    const escapedFn = fm[1].replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const calls = [...afterHeader.matchAll(new RegExp(`(?<![A-Za-z0-9_$.])${escapedFn}\\s*\\(`, 'gu'))]
    if (calls.length === 0) return false
    let validCalls = true
    for (const cm of calls) {
      const openIdx = cm.index + cm[0].length - 1
      const cp = findBalancedDelim(afterHeader, openIdx, '(', ')')
      if (!cp || !isRawSliceExpr(cp.slice(1, -1))) {
        validCalls = false
        break
      }
      afterHeader = blankRange(afterHeader, cm.index, openIdx + cp.length)
    }
    if (validCalls && !hasProcessArgv(afterHeader)) return true
  }
  return false
}

function analyzeScriptFlags(source) {
  const code = stripJsComments(source)
  const flags = new Set()
  const { bare, namespaces } = findUtilParseArgsCallees(code)
  if (bare.size === 0 && namespaces.size === 0) {
    return { flags, exhaustive: false, reason: 'no authoritative util.parseArgs definition' }
  }
  const masked = maskJsNonCode(code)
  const callSites = []
  for (const name of bare) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const re = new RegExp(`(?<![A-Za-z0-9_$.])${escaped}\\s*\\(`, 'gu')
    for (const m of masked.matchAll(re)) {
      const before = masked.slice(Math.max(0, m.index - 20), m.index)
      if (/\b(?:function|class)\s+$/u.test(before)) continue
      callSites.push(m.index + m[0].length - 1)
    }
  }
  for (const ns of namespaces) {
    const escaped = ns.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const re = new RegExp(`(?<![A-Za-z0-9_$.])${escaped}\\s*\\.\\s*parseArgs\\s*\\(`, 'gu')
    for (const m of masked.matchAll(re)) {
      callSites.push(m.index + m[0].length - 1)
    }
  }
  if (callSites.length === 0) return { flags, exhaustive: false, reason: 'util.parseArgs not called' }
  if (callSites.length > 1) return { flags, exhaustive: false, reason: 'multiple util.parseArgs calls' }

  const parenBlock = findBalancedDelim(code, callSites[0], '(', ')')
  if (!parenBlock) return { flags, exhaustive: false, reason: 'unclosed util.parseArgs call' }
  const argText = parenBlock.slice(1, -1).trim().replace(/,\s*$/u, '').trim()
  if (!argText.startsWith('{') || findBalancedDelim(argText, 0, '{', '}') !== argText) {
    return { flags, exhaustive: false, reason: 'dynamic util.parseArgs config' }
  }
  const topParsed = parseStaticObjectEntries(argText)
  if (!topParsed.ok) return { flags, exhaustive: false, reason: topParsed.reason }
  const allowedConfigKeys = new Set(['args', 'options', 'strict', 'allowPositionals', 'allowNegative', 'tokens'])
  for (const key of topParsed.entries.keys()) {
    if (!allowedConfigKeys.has(key)) return { flags, exhaustive: false, reason: `unknown util.parseArgs key "${key}"` }
  }
  if (topParsed.entries.has('strict') && topParsed.entries.get('strict') !== 'true') {
    return { flags, exhaustive: false, reason: 'util.parseArgs strict is not statically true' }
  }
  let allowNegative = false
  if (topParsed.entries.has('allowNegative')) {
    const negVal = topParsed.entries.get('allowNegative')
    if (negVal === 'true') allowNegative = true
    else if (negVal === 'false') allowNegative = false
    else return { flags, exhaustive: false, reason: 'dynamic util.parseArgs allowNegative' }
  }
  const optionsRaw = topParsed.entries.get('options')
  if (!optionsRaw || !optionsRaw.startsWith('{') || findBalancedDelim(optionsRaw, 0, '{', '}') !== optionsRaw) {
    return { flags, exhaustive: false, reason: 'dynamic util.parseArgs options' }
  }
  const optsParsed = parseStaticObjectEntries(optionsRaw)
  if (!optsParsed.ok) return { flags, exhaustive: false, reason: optsParsed.reason }
  for (const [optName, optDescRaw] of optsParsed.entries) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/u.test(optName)) {
      return { flags, exhaustive: false, reason: 'non-static option name' }
    }
    if (!optDescRaw.startsWith('{') || findBalancedDelim(optDescRaw, 0, '{', '}') !== optDescRaw) {
      return { flags, exhaustive: false, reason: `dynamic descriptor for "${optName}"` }
    }
    const descParsed = parseStaticObjectEntries(optDescRaw)
    if (!descParsed.ok) return { flags, exhaustive: false, reason: descParsed.reason }
    const typeRaw = descParsed.entries.get('type')
    let optType = null
    if (typeRaw === "'boolean'" || typeRaw === '"boolean"') optType = 'boolean'
    else if (typeRaw === "'string'" || typeRaw === '"string"') optType = 'string'
    else return { flags, exhaustive: false, reason: `dynamic option type for "${optName}"` }
    flags.add(`--${optName}`)
    if (allowNegative && optType === 'boolean') flags.add(`--no-${optName}`)
  }
  if (!isExclusiveCliParseArgs(code, masked, callSites[0], parenBlock, topParsed.entries.get('args'))) {
    return { flags, exhaustive: false, reason: 'CLI arguments inspected or transformed outside util.parseArgs' }
  }
  return { flags, exhaustive: true, reason: 'static util.parseArgs options' }
}

function checkInstructionRefs(root, allEntries, agentsFiles, extraSelectors, excludeRegexes, noRefCheck, errors, advisories = [], mergeBase = undefined) {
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
  const hasCanonicalRatchetAdoption = (cwdDir, scriptArgs, explicitCwd) => {
    if (fileExistsAt(join(root, 'scripts/governance/ratchet.config.json'))) return true
    if (fileExistsAt(join(root, 'scripts/governance/ratchet.baseline.json'))) return true
    for (let i = 0; i < scriptArgs.length; i++) {
      const arg = scriptArgs[i]
      if (arg === '--config' && scriptArgs[i + 1]) {
        if (resolveFile(cwdDir, scriptArgs[i + 1], explicitCwd) !== null) return true
      } else if (arg.startsWith('--config=')) {
        if (resolveFile(cwdDir, arg.slice('--config='.length), explicitCwd) !== null) return true
      }
    }
    if (mergeBase !== undefined) {
      if (gitShow(root, mergeBase, 'scripts/governance/ratchet.baseline.json') !== null) return true
      if (gitShow(root, mergeBase, 'scripts/governance/ratchet.config.json') !== null) return true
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

  const countUnbalancedTrailingParens = (text) => {
    let quote = null
    let balance = 0
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (quote) {
        if (c === '\\' && quote === '"' && i + 1 < text.length) i++
        else if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === '`') {
        quote = c
      } else if (c === '(') {
        balance++
      } else if (c === ')') {
        balance--
      }
    }
    let pops = 0
    let trimmed = text
    while (balance < 0 && trimmed.endsWith(')')) {
      trimmed = trimmed.slice(0, -1).trimEnd()
      balance++
      pops++
    }
    return { segment: trimmed, pops }
  }

  const checkCommandSegment = (mdFile, cwdState, cwdStack, lineNo, rawSeg) => {
    let segment = rawSeg.text.trim()
    while (segment.startsWith('(') && !segment.startsWith('$(')) {
      cwdStack.push({ dir: cwdState.dir, explicit: cwdState.explicit })
      segment = segment.slice(1).trim()
    }
    const stripped = countUnbalancedTrailingParens(segment)
    segment = stripped.segment
    const popCount = stripped.pops
    const isolated = rawSeg.prevOp === '|' || rawSeg.nextOp === '|' || rawSeg.nextOp === '&'
    const activeState = isolated ? { dir: cwdState.dir, explicit: cwdState.explicit } : cwdState
    const finish = () => {
      for (let i = 0; i < popCount && cwdStack.length > 0; i++) {
        const saved = cwdStack.pop()
        cwdState.dir = saved.dir
        cwdState.explicit = saved.explicit
      }
    }

    let cleaned = segment.replace(/^\$\s+/u, '').trim()
    const tokens = tokenizeShell(cleaned)
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[0])) tokens.shift()
    while (tokens.length > 0 && ['then', 'do', 'else', 'elif'].includes(tokens[0])) tokens.shift()
    if (tokens.length > 0 && ['if', 'for', 'while', 'until', 'case'].includes(tokens[0])) {
      cwdState.compoundDepth++
      tokens.shift()
      while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[0])) tokens.shift()
    } else if (tokens.length > 0 && ['fi', 'done', 'esac'].includes(tokens[0])) {
      cwdState.compoundDepth = Math.max(0, cwdState.compoundDepth - 1)
      return finish()
    }
    if (tokens.length === 0) return finish()
    const cmd = tokens[0]
    if (cmd === 'pushd' || cmd === 'popd') {
      advisories.push(`${mdFile}:${lineNo}: skipped cwd-relative command checks after "${cmd}"`)
      activeState.dir = null
      return finish()
    }
    if (cmd === 'cd') {
      if (rawSeg.prevOp === '||' || (cwdState.compoundDepth > 0 && cwdStack.length === 0)) {
        advisories.push(`${mdFile}:${lineNo}: skipped cwd-relative command checks after conditional cd`)
        activeState.dir = null
        return finish()
      }
      let argIdx = 1
      while (argIdx < tokens.length && (tokens[argIdx] === '-P' || tokens[argIdx] === '-L')) argIdx++
      const target = tokens[argIdx]
      if (!target || target === '-' || !isConcretePath(target) || activeState.dir === null) {
        advisories.push(`${mdFile}:${lineNo}: skipped cwd-relative command checks after dynamic cd "${target ?? ''}"`)
        activeState.dir = null
        return finish()
      }
      const fromLocal = resolve(activeState.dir, target)
      let nextDir = fromLocal
      if (!activeState.explicit && !dirExistsAt(fromLocal) && activeState.dir !== root) {
        const fromRoot = resolve(root, target)
        if (dirExistsAt(fromRoot)) nextDir = fromRoot
      }
      if (!dirExistsAt(nextDir)) {
        errors.push(`${mdFile}:${lineNo}: command cd targets missing directory "${target}"`)
        activeState.dir = null
      } else {
        activeState.dir = nextDir
        activeState.explicit = true
      }
      return finish()
    }
    if (activeState.dir === null) return finish()

    if ((cmd === 'npm' || cmd === 'pnpm' || cmd === 'yarn') && tokens[1] === 'run' && tokens[2]) {
      const scriptName = tokens[2]
      if (/^[A-Za-z0-9_:.-]+$/u.test(scriptName)) {
        const scripts = findPackageScripts(activeState.dir)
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
    const resolved = resolveFile(activeState.dir, scriptTok, activeState.explicit)
    if (!resolved) {
      const canonicalRel = relative(root, resolve(activeState.dir, scriptTok)).split(sep).join('/')
      const scriptArgs = tokens.slice(idx + 1)
      if (canonicalRel === 'scripts/governance/ratchet-baseline.mjs' && !hasCanonicalRatchetAdoption(activeState.dir, scriptArgs, activeState.explicit)) {
        advisories.push(`${mdFile}:${lineNo}: skipped optional unadopted script "${scriptTok}" (no ratchet config or baseline found)`)
        return finish()
      }
      errors.push(`${mdFile}:${lineNo}: command references missing script "${scriptTok}"`)
      return finish()
    }
    if (cmd === 'node' && /\.(?:mjs|cjs|js|ts)$/iu.test(scriptTok) && !isNodeTest) {
      const analysis = getScriptFlagAnalysis(resolved.abs)
      for (const arg of tokens.slice(idx + 1)) {
        if (arg === '--') break
        const flagMatch = /^(--[A-Za-z0-9][A-Za-z0-9-]*)(?:=.*)?$/u.exec(arg)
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
      const cwdState = { dir: fromDir, explicit: false, compoundDepth: 0 }
      const cwdStack = []
      for (const seg of splitShellSegments(span)) {
        checkCommandSegment(mdFile, cwdState, cwdStack, lineNo, seg)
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
    let cwdState = { dir: fromDir, explicit: false, compoundDepth: 0 }
    let cwdStack = []
    let inComment = false
    let pendingCmd = ''
    let pendingLineNo = 0
    let inIndented = false
    let inList = false
    let previousBlank = true

    const flushCommand = () => {
      if (!pendingCmd.trim()) return
      for (const seg of splitShellSegments(pendingCmd)) {
        checkCommandSegment(mdFile, cwdState, cwdStack, pendingLineNo, seg)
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
          cwdState = { dir: fromDir, explicit: false, compoundDepth: 0 }
          cwdStack = []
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
          cwdState = { dir: fromDir, explicit: false, compoundDepth: 0 }
          cwdStack = []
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
  const options = readCliOptions(process.argv.slice(2))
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

  const mergeBase = options.base === undefined ? undefined : resolveBase(root, options.base)
  const agentsFiles = checkAgentsTree(root, allEntries, excludes, errors)
  checkInstructionRefs(root, allEntries, agentsFiles, options.checkRefs, excludes, options.noRefCheck, errors, advisories, mergeBase)

  const defaultPm = 'docs/postmortem'
  if (options.postmortems !== undefined) {
    checkPostmortems(root, options.postmortems, allEntries, errors)
  } else if (existsSync(resolve(root, defaultPm)) && statSync(resolve(root, defaultPm)).isDirectory()) {
    checkPostmortems(root, defaultPm, allEntries, errors)
  }

  for (const [fileA, fileB] of options.bilingual) {
    checkBilingualPair(root, fileA, fileB, errors)
  }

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
