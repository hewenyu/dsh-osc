#!/usr/bin/env node
// sustainable-engineering v2.0.0

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const VERSION = '2.0.0'
const DEFAULT_EXCLUDES = ['vendor/**', 'third_party/**', '**/node_modules/**', '**/*.min.*', '**/*.d.ts']
const SLASH_EXT = /\.(?:[mc]?[jt]sx?|go|rs|java|kt|cc?|cpp|h|hpp|cs|swift)$/iu
const HASH_EXT = /\.(?:py|sh|bash|zsh|rb|ya?ml|toml)$/iu
const JS_TS_EXT = /\.(?:[mc]?[jt]sx?)$/iu
const GO_EXT = /\.go$/iu
const RS_EXT = /\.rs$/iu
const PY_EXT = /\.py$/iu
const SH_EXT = /\.(?:sh|bash|zsh)$/iu
const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'yield', 'await', 'of', 'else', 'do',
])
const PLACEHOLDER_REASON = /^(?:todo|fixme|tbd|later|hack|temp|fix|wip)\b/iu
const OPERATIONAL_WARNING = /\b(?:DO NOT (?:REMOVE|EDIT|MODIFY|TOUCH)|IMPORTANT:|WARNING:|MUST (?:CALL|RUN|STAY)|KEEP IN SYNC)\b/iu
const TASK_MARKER = /(?<!\/)\b(?:TODO|FIXME|HACK|XXX)\b(?!\/)/u
const COMMENTED_CODE = /^(?:const|let|var|function|return|import|export|if\s*\(|for\s*\(|while\s*\(|def\s+\w+\s*\(|class\s+\w+\s*[:({])\b/u
const DIRECTIVE_PATTERNS = [
  /^go:(?:embed|generate|build|linkname|noinline|nosplit|cgo_)/u,
  /^\+build\b/u,
  /^\/\s*<reference\b/u,
  /@__(?:PURE|NO_SIDE_EFFECTS)__/u,
  /\bwebpack(?:ChunkName|Ignore|Include|Mode|Prefetch|Preload)\b/u,
  /\b(?:istanbul|c8|v8)\s+ignore\b/u,
  /^prettier-ignore\b/u,
  /^biome-ignore\b/u,
  /^-\*- coding[:=]/u,
  /^coding[:=]\s*[-\w.]+/u,
  /^pragma:\s*no cover/u,
  /^fmt:\s*(?:off|on|skip)\b/u,
  /^yapf:\s*(?:disable|enable)\b/u,
  /^isort:\s*(?:skip|off|on)\b/u,
  /^mypy:/u,
  /^pyright:\s*ignore/u,
  /^shellcheck\s+(?:disable|shell)=/u,
  /^(?:SBATCH|PBS|BSUB|SLURM|LSF)\b/u,
  /^frozen_string_literal:/u,
  /^encoding:\s*[-\w.]+/u,
  /^rubocop:(?:disable|enable|todo)\b/u,
  /^typed:\s*(?:strict|true|false|ignore)\b/u,
  /^NOLINT\b/u,
  /^noinspection\b/u,
  /^yaml-language-server:/u,
  /^[a-z][\w.-]*\s+v\d+\.\d+\.\d+$/u,
]

const HELP = `Usage: node verify-diff-hygiene.mjs [--root <dir>] [--exclude <glob>]... [--allow <regex>]... [--json]
         [--base <git-ref> | --files <repo-path>...]
         [--snapshot <out-file> | --verify-clean <snapshot-file>]

Delete every source comment. The default run scans every code file in the repository and fails on
any comment that is not a directive the toolchain itself parses, on @ts-ignore, and on a suppression
(@ts-expect-error, @ts-nocheck, eslint-disable, type: ignore, noqa, nolint, #[allow]) that carries no
concrete reason. Markdown and other prose files are out of scope: decisions belong in docs/ and
.agents/notes/, not in source comments. Snapshots prove a read-only run left the worktree unchanged.

Options:
  --root <dir>                    Repository root (default: cwd).
  --base <git-ref>                Narrow the scan to comment spans touching lines added since merge-base(<git-ref>, HEAD).
  --files <repo-path>...          Narrow the scan to the named repository-relative files.
  --exclude <glob>                Additional paths to skip (repeatable).
  --allow <regex>                 Extra directive pattern to keep, matched against the comment body (repeatable).
  --snapshot <out-file>           Record a worktree snapshot JSON outside --root and exit 0.
  --verify-clean <snapshot-file>  Verify the worktree still matches <snapshot-file> (exit 1 on drift).
  --json                          Emit machine-readable JSON.
  --version                       Print the version.
  -h, --help                      Show this help.

Exit codes: 0 clean, 1 comment, suppression, or worktree drift, 2 usage, config, or environment error.`

class UsageError extends Error {}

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
      allowPositionals: true,
      tokens: true,
      options: {
        root: { type: 'string' },
        base: { type: 'string' },
        files: { type: 'string', multiple: true },
        exclude: { type: 'string', multiple: true },
        allow: { type: 'string', multiple: true },
        snapshot: { type: 'string' },
        'verify-clean': { type: 'string' },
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
    base: undefined,
    files: [],
    hasFiles: false,
    exclude: [],
    allow: [],
    snapshot: undefined,
    verifyClean: undefined,
    json: false,
    help: false,
    version: false,
  }
  let inFiles = false
  for (const tok of parsed.tokens) {
    if (tok.kind === 'positional' && inFiles) {
      options.files.push(validateRelPath(tok.value, '--files'))
      continue
    }
    if (tok.kind !== 'option') throw new UsageError(`unknown argument: ${tok.value ?? '--'}`)
    inFiles = false
    if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'json') options.json = true
    else if (tok.name === 'files') {
      options.hasFiles = true
      if (tok.value.startsWith('-')) throw new UsageError(`--files requires a value, not an option: ${tok.value}`)
      options.files.push(validateRelPath(tok.value, '--files'))
      inFiles = true
    } else {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} requires a value, not an option: ${tok.value}`)
      if (tok.name === 'root') options.root = tok.value
      else if (tok.name === 'base') options.base = tok.value
      else if (tok.name === 'exclude') options.exclude.push(tok.value)
      else if (tok.name === 'allow') options.allow.push(tok.value)
      else if (tok.name === 'snapshot') options.snapshot = tok.value
      else if (tok.name === 'verify-clean') options.verifyClean = tok.value
    }
  }
  if (options.help || options.version) return options
  if (options.snapshot !== undefined && (options.base !== undefined || options.hasFiles || options.verifyClean !== undefined)) {
    throw new UsageError('--snapshot cannot be combined with --base, --files, or --verify-clean')
  }
  if (options.base !== undefined && options.hasFiles) {
    throw new UsageError('choose either --base or --files, not both')
  }
  return options
}

function compileAllowPatterns(patterns) {
  return patterns.map((pattern) => {
    try {
      return new RegExp(pattern, 'u')
    } catch (error) {
      throw new UsageError(`--allow is not a valid regular expression: ${pattern} (${error.message})`)
    }
  })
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
  return { root: resolve(root), files, gitStatus }
}

function diffStates(before, after) {
  const added = []
  const removed = []
  const modified = []
  const all = new Set([...Object.keys(before.files), ...Object.keys(after.files)])
  for (const path of [...all].sort()) {
    const prev = before.files[path]
    const curr = after.files[path]
    if (prev === undefined) added.push(path)
    else if (curr === undefined) removed.push(path)
    else if (prev !== curr) modified.push(path)
  }
  const statusChanged = before.gitStatus !== after.gitStatus
  return { added, removed, modified, statusChanged, clean: added.length === 0 && removed.length === 0 && modified.length === 0 && !statusChanged }
}

function scanSlashFile(text, filePath) {
  const isJsTs = JS_TS_EXT.test(filePath)
  const isGo = GO_EXT.test(filePath)
  const isRust = RS_EXT.test(filePath)
  const comments = []
  const codeLines = new Map()
  const addCodeChar = (line, ch) => {
    codeLines.set(line, (codeLines.get(line) ?? '') + ch)
  }

  const len = text.length
  let i = 0
  let line = 1
  let canStartRegex = true
  const templateBraceStack = []

  const updateRegexStateFromWord = (word) => {
    canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word)
  }

  while (i < len) {
    const ch = text[i]
    const next = text[i + 1]

    if (ch === '\n') {
      line++
      i++
      continue
    }

    if (ch === '/' && next === '/') {
      const startLine = line
      let raw = '//'
      i += 2
      while (i < len && text[i] !== '\n') {
        raw += text[i++]
      }
      comments.push({ startLine, endLine: line, raw, text: raw.slice(2), kind: 'line' })
      continue
    }

    if (ch === '/' && next === '*') {
      const startLine = line
      let raw = '/*'
      i += 2
      while (i < len) {
        const c = text[i]
        raw += c
        if (c === '\n') line++
        if (c === '*' && text[i + 1] === '/') {
          raw += '/'
          i += 2
          break
        }
        i++
      }
      comments.push({ startLine, endLine: line, raw, text: raw.slice(2, raw.endsWith('*/') ? -2 : undefined), kind: 'block' })
      continue
    }

    if (isRust && (ch === 'r' || ch === 'b') && (next === '"' || next === '#' || (ch === 'b' && next === 'r'))) {
      let k = i
      if (text[k] === 'b') k++
      if (text[k] === 'r') {
        k++
        let hashes = 0
        while (text[k] === '#') {
          hashes++
          k++
        }
        if (text[k] === '"') {
          k++
          const endSeq = `"${'#'.repeat(hashes)}`
          while (k < len && !text.startsWith(endSeq, k)) {
            if (text[k] === '\n') line++
            k++
          }
          i = Math.min(len, k + endSeq.length)
          canStartRegex = false
          continue
        }
      }
    }

    if (ch === '"' || ch === "'") {
      if (isRust && ch === "'") {
        const after = text.slice(i + 1, i + 32)
        if (/^[A-Za-z_][A-Za-z0-9_]*(?!')/u.test(after) && after[1] !== "'") {
          const isCharLiteral = /^'(?:\\.|[^'\\])'/u.test(text.slice(i, i + 6))
          if (!isCharLiteral) {
            addCodeChar(line, ch)
            i++
            continue
          }
        }
      }
      const quote = ch
      i++
      while (i < len) {
        const c = text[i]
        if (c === '\\') {
          if (text[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (c === '\n') line++
        if (c === quote) {
          i++
          break
        }
        i++
      }
      canStartRegex = false
      continue
    }

    if (ch === '`') {
      i++
      if (isGo) {
        while (i < len) {
          if (text[i] === '\n') line++
          if (text[i] === '`') {
            i++
            break
          }
          i++
        }
        canStartRegex = false
        continue
      }
      while (i < len) {
        const c = text[i]
        if (c === '\\') {
          if (text[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (c === '\n') line++
        if (c === '`') {
          i++
          canStartRegex = false
          break
        }
        if (c === '$' && text[i + 1] === '{') {
          templateBraceStack.push(1)
          i += 2
          canStartRegex = true
          break
        }
        i++
      }
      continue
    }

    if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]++
      addCodeChar(line, ch)
      canStartRegex = true
      i++
      continue
    }

    if (ch === '}' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1]--
      if (templateBraceStack[templateBraceStack.length - 1] === 0) {
        templateBraceStack.pop()
        i++
        while (i < len) {
          const c = text[i]
          if (c === '\\') {
            if (text[i + 1] === '\n') line++
            i += 2
            continue
          }
          if (c === '\n') line++
          if (c === '`') {
            i++
            canStartRegex = false
            break
          }
          if (c === '$' && text[i + 1] === '{') {
            templateBraceStack.push(1)
            i += 2
            canStartRegex = true
            break
          }
          i++
        }
        continue
      }
      addCodeChar(line, ch)
      canStartRegex = true
      i++
      continue
    }

    if (isJsTs && ch === '/' && canStartRegex) {
      let k = i + 1
      let inClass = false
      let valid = false
      while (k < len && text[k] !== '\n') {
        const c = text[k]
        if (c === '\\') {
          k += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          valid = true
          k++
          while (k < len && /[a-z]/iu.test(text[k])) k++
          break
        }
        k++
      }
      if (valid) {
        i = k
        canStartRegex = false
        continue
      }
    }

    if (/\s/u.test(ch)) {
      addCodeChar(line, ch)
      i++
      continue
    }

    if (/[A-Za-z0-9_$]/u.test(ch)) {
      let word = ch
      i++
      while (i < len && /[A-Za-z0-9_$]/u.test(text[i])) word += text[i++]
      addCodeChar(line, word)
      updateRegexStateFromWord(word)
      continue
    }

    addCodeChar(line, ch)
    canStartRegex = ch !== ')' && ch !== ']'
    i++
  }

  return { comments, codeLines }
}

function scanHashFile(text, filePath) {
  const isPy = PY_EXT.test(filePath)
  const isSh = SH_EXT.test(filePath)
  const comments = []
  const len = text.length
  let i = 0
  let line = 1

  if (text.startsWith('#!')) {
    while (i < len && text[i] !== '\n') i++
  }

  while (i < len) {
    const ch = text[i]
    if (ch === '\n') {
      line++
      i++
      continue
    }
    if (isPy && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const delim = text.slice(i, i + 3)
      i += 3
      while (i < len) {
        if (text[i] === '\\') {
          if (text[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (text[i] === '\n') line++
        if (text.startsWith(delim, i)) {
          i += 3
          break
        }
        i++
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      while (i < len) {
        const c = text[i]
        if (c === '\\' && !(isSh && quote === "'")) {
          if (text[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (c === '\n') line++
        if (c === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (isSh && ch === '$' && (text[i + 1] === '#' || (text[i + 1] === '{' && text[i + 2] === '#'))) {
      i += text[i + 1] === '#' ? 2 : 3
      continue
    }
    if (ch === '#') {
      const startLine = line
      let raw = ''
      while (i < len && text[i] !== '\n') raw += text[i++]
      comments.push({ startLine, endLine: line, raw, text: raw.slice(1), kind: 'line' })
      continue
    }
    i++
  }

  return { comments, codeLines: new Map() }
}

function collectAddedLines(root, mergeBase) {
  const addedByFile = new Map()
  const diff = git(root, ['-c', 'core.quotepath=false', 'diff', '-U0', '--no-ext-diff', '--relative', '--diff-filter=ACMR', mergeBase, '--'])
  let currentFile = null
  for (const rawLine of diff.split('\n')) {
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4)
      if (target === '/dev/null') currentFile = null
      else currentFile = target.startsWith('b/') ? target.slice(2) : target
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(rawLine)
    if (hunk && currentFile) {
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])
      if (count > 0) {
        const lines = addedByFile.get(currentFile) ?? new Set()
        for (let ln = start; ln < start + count; ln++) lines.add(ln)
        addedByFile.set(currentFile, lines)
      }
    }
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  for (const relPath of untracked) {
    const abs = join(root, relPath)
    if (!lstatSync(abs, { throwIfNoEntry: false })?.isFile()) continue
    const lineCount = readFileSync(abs, 'utf8').split(/\r?\n/u).length
    const lines = new Set()
    for (let ln = 1; ln <= lineCount; ln++) lines.add(ln)
    addedByFile.set(relPath, lines)
  }
  return addedByFile
}

function collectRepoPaths(root) {
  if (isGitWorkTree(root)) {
    return [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean))].sort()
  }
  const paths = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) paths.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return paths.sort()
}

function overlaps(span, lineSet) {
  if (lineSet === null) return true
  for (let ln = span.startLine; ln <= span.endLine; ln++) {
    if (lineSet.has(ln)) return true
  }
  return false
}

function isExplainedTsExpectError(text) {
  const match = /@ts-(?:expect-error|nocheck)\b[ \t]*(?::|--|—)[ \t]*(\S[^\r\n]*)/u.exec(text)
  if (!match) return false
  const reason = match[1].replace(/\*\/\s*$/u, '').trim()
  return reason.length >= 8 && !PLACEHOLDER_REASON.test(reason)
}

function isExplainedEslintDisable(text) {
  const match = /\beslint-disable(?:-(?:next-)?line)?\b([^\r\n]*)/u.exec(text)
  if (!match) return true
  const rest = match[1].replace(/\*\/\s*$/u, '').trim()
  const sepIdx = rest.indexOf('--')
  if (sepIdx === -1) return false
  const rulesPart = rest.slice(0, sepIdx).trim()
  const reasonPart = rest.slice(sepIdx + 2).trim()
  return rulesPart.length > 0 && reasonPart.length >= 6 && !PLACEHOLDER_REASON.test(reasonPart)
}

function isExplainedTypeIgnore(text) {
  const match = /\btype:\s*ignore\b([^\r\n]*)/u.exec(text)
  if (!match) return true
  const rest = match[1]
  return /\[[A-Za-z0-9_,\s-]+\]/u.test(rest) && /#\s*\S.{5,}/u.test(rest)
}

function isExplainedNoqa(text) {
  const match = /\bnoqa\b([^\r\n]*)/u.exec(text)
  if (!match) return true
  return /^:\s*[A-Z][A-Z0-9,\s-]*/u.test(match[1])
}

function isExplainedNolint(text) {
  const match = /\bnolint\b([^\r\n]*)/u.exec(text)
  if (!match) return true
  return /^:[A-Za-z0-9_,-]+.*\/\/\s*\S.{5,}/u.test(match[1])
}

function isSectionBanner(text) {
  for (const rawLine of text.split(/\r?\n/u)) {
    const cleaned = rawLine.replace(/^[ \t/*#-]+|[ \t/*#-]+$/gu, '').trim()
    const rawTrimmed = rawLine.replace(/^[ \t/*#]+|[ \t/*#]+$/gu, '').trim()
    if (/^[-=*~#_]{6,}$/u.test(rawTrimmed)) return true
    if (/^[-=*~]{4,}\s+.+\s+[-=*~]{4,}$/u.test(rawTrimmed)) return true
    if (cleaned === '' && rawTrimmed.length >= 6) return true
  }
  return false
}

function commentMessage(body) {
  if (TASK_MARKER.test(body)) return 'Delete this task marker; track it in the issue tracker or a decision note.'
  if (OPERATIONAL_WARNING.test(body)) return 'Delete this warning comment; encode the invariant in types, a runtime check, a test, or a ratchet.'
  if (COMMENTED_CODE.test(body.trim())) return 'Delete this commented-out code; Git history keeps old versions.'
  if (isSectionBanner(body)) return 'Delete this decorative banner; extract well-named functions or modules instead.'
  return 'Delete this comment; keep module and public contracts in docs/, rationale in .agents/notes/, and reshape the code so it explains itself.'
}

function checkFile(relPath, content, targetLines, violations, extraAllowed) {
  const isSlash = SLASH_EXT.test(relPath)
  const isHash = HASH_EXT.test(relPath)
  if (!isSlash && !isHash) return
  const parsed = isSlash ? scanSlashFile(content, relPath) : scanHashFile(content, relPath)
  const rawLines = content.split(/\r?\n/u)
  const isJsTs = JS_TS_EXT.test(relPath)
  const isPy = PY_EXT.test(relPath)
  const isGo = GO_EXT.test(relPath)
  const packageIndex = isGo ? rawLines.findIndex(line => /^\s*package\s/u.test(line)) : -1

  for (const span of parsed.comments) {
    if (!overlaps(span, targetLines)) continue
    const body = span.text
    const trimmed = body.trim()
    if (span.startLine <= packageIndex && /^\/\/ Code generated .* DO NOT EDIT\.$/u.test(rawLines[span.startLine - 1])) continue
    const snippet = span.raw.trim().split(/\r?\n/u)[0].slice(0, 120)
    const push = (rule, message) => violations.push({ file: relPath, line: span.startLine, rule, message, text: snippet })

    if (isJsTs && /@ts-ignore\b/u.test(body)) {
      push('banned-ts-ignore', 'Replace @ts-ignore by fixing the boundary type or using an explained @ts-expect-error.')
      continue
    }
    if (isJsTs && /@ts-(?:expect-error|nocheck)\b/u.test(body)) {
      if (!isExplainedTsExpectError(body)) push('unexplained-suppression', 'Use @ts-expect-error: <concrete external reason (>= 8 chars)> or fix the type error.')
      continue
    }
    if (isJsTs && /\beslint-disable(?:-(?:next-)?line)?\b/u.test(body)) {
      if (!isExplainedEslintDisable(body)) push('unexplained-suppression', 'Name the exact ESLint rule and append "-- <reason>" or fix the root issue.')
      continue
    }
    if (isPy && /\btype:\s*ignore\b/u.test(body)) {
      if (!isExplainedTypeIgnore(body)) push('unexplained-suppression', 'Specify the error code in brackets and a "# <reason>" explanation.')
      continue
    }
    if (isPy && /\bnoqa\b/u.test(body)) {
      if (!isExplainedNoqa(body)) push('unexplained-suppression', 'Specify explicit Ruff/Flake8 rule codes after "# noqa: <code>".')
      continue
    }
    if (isGo && /\bnolint\b/u.test(body)) {
      if (!isExplainedNolint(body)) push('unexplained-suppression', 'Specify explicit linter name(s) and "// <reason>" after //nolint:<name>.')
      continue
    }
    if (DIRECTIVE_PATTERNS.some(re => re.test(trimmed)) || extraAllowed.some(re => re.test(trimmed))) continue
    push('comment', commentMessage(body))
  }

  if (RS_EXT.test(relPath)) {
    for (const [lineNum, code] of parsed.codeLines) {
      if (targetLines !== null && !targetLines.has(lineNum)) continue
      if (!/#!?\[allow\([^)]+\)\]/u.test(code)) continue
      violations.push({
        file: relPath,
        line: lineNum,
        rule: 'unexplained-suppression',
        message: 'Remove #[allow(...)] and fix the warning; under the no-comment policy no comment can justify it.',
        text: (rawLines[lineNum - 1] ?? code).trim().slice(0, 120),
      })
    }
  }
}

function scanTargets(root, fileMap, excludeRegexes, violations, extraAllowed) {
  let scannedFiles = 0
  for (const [relPath, lineSet] of [...fileMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (excludeRegexes.some(re => re.test(relPath))) continue
    if (!SLASH_EXT.test(relPath) && !HASH_EXT.test(relPath)) continue
    const abs = join(root, relPath)
    if (!existsSync(abs) || !lstatSync(abs).isFile()) continue
    const buf = readFileSync(abs)
    if (buf.subarray(0, 8192).includes(0)) continue
    scannedFiles++
    checkFile(relPath, buf.toString('utf8'), lineSet, violations, extraAllowed)
  }
  return scannedFiles
}

function main() {
  const options = readCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`verify-diff-hygiene (sustainable-engineering) ${VERSION}`)
    return 0
  }
  const root = resolve(options.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`root is not a directory: ${options.root}`)

  if (options.snapshot !== undefined) {
    const outPath = resolve(options.snapshot)
    if (!isOutsideRoot(root, outPath)) {
      throw new UsageError(`--snapshot file must be outside --root: ${options.snapshot}`)
    }
    writeFileSync(outPath, `${JSON.stringify(captureState(root), null, 2)}\n`)
    console.log(`verify-diff-hygiene: snapshot saved to ${outPath}`)
    return 0
  }

  const extraAllowed = compileAllowPatterns(options.allow)
  const excludeRegexes = [...DEFAULT_EXCLUDES, ...options.exclude].map(glob => new RegExp(`^${globSource(glob)}$`, 'u'))
  const violations = []
  let scannedFiles = 0
  let snapshotDrift = null

  const wantsScan = options.base !== undefined || options.hasFiles || options.verifyClean === undefined
  if (wantsScan) {
    const fileMap = new Map()
    if (options.base !== undefined) {
      const mergeBase = resolveBase(root, options.base)
      for (const [relPath, lineSet] of collectAddedLines(root, mergeBase)) fileMap.set(relPath, lineSet)
    } else if (options.hasFiles) {
      for (const relPath of options.files) {
        const abs = resolve(root, relPath)
        if (!existsSync(abs) || !lstatSync(abs).isFile()) {
          throw new UsageError(`file not found: ${relPath}`)
        }
        fileMap.set(relPath, null)
      }
    } else {
      for (const relPath of collectRepoPaths(root)) fileMap.set(relPath, null)
    }
    scannedFiles = scanTargets(root, fileMap, excludeRegexes, violations, extraAllowed)
  }

  if (options.verifyClean !== undefined) {
    const snapPath = resolve(options.verifyClean)
    if (!existsSync(snapPath)) throw new UsageError(`snapshot not found: ${options.verifyClean}`)
    let before
    try {
      before = JSON.parse(readFileSync(snapPath, 'utf8'))
    } catch (error) {
      throw new UsageError(`cannot parse snapshot ${options.verifyClean}: ${error.message}`)
    }
    if (!before || typeof before.files !== 'object' || before.files === null) {
      throw new UsageError(`invalid snapshot schema: ${options.verifyClean}`)
    }
    snapshotDrift = diffStates(before, captureState(root))
  }

  const blockingCount = violations.length + (snapshotDrift && !snapshotDrift.clean ? 1 : 0)
  const payload = { ok: blockingCount === 0, scannedFiles, violations, snapshotDrift }
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    if (snapshotDrift && !snapshotDrift.clean) {
      console.error('verify-diff-hygiene: worktree changed since snapshot:')
      for (const p of snapshotDrift.added) console.error(`  added: ${p}`)
      for (const p of snapshotDrift.removed) console.error(`  removed: ${p}`)
      for (const p of snapshotDrift.modified) console.error(`  modified: ${p}`)
      if (snapshotDrift.statusChanged && snapshotDrift.added.length === 0 && snapshotDrift.removed.length === 0 && snapshotDrift.modified.length === 0) {
        console.error('  git status changed')
      }
    }
    if (violations.length > 0) {
      console.error(`verify-diff-hygiene failed (${violations.length} blocking finding(s)):`)
      for (const v of violations) console.error(`  ${v.file}:${v.line}  [${v.rule}] ${v.message}\n      ${v.text}`)
    }
    if (blockingCount === 0) {
      console.log(`verify-diff-hygiene: ${scannedFiles} source file(s) clean${snapshotDrift ? '; worktree matches snapshot' : ''}.`)
    }
  }
  return blockingCount === 0 ? 0 : 1
}

try {
  process.exitCode = main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`verify-diff-hygiene: ${error.message}\nRun with --help for usage.`)
    process.exitCode = 2
  } else throw error
}
