#!/usr/bin/env node
// sustainable-engineering v1.5.0
/**
 * verify-agent-notes: enforce the path-encoded layout, metadata, and format of Agent Notes.
 *
 * Layout: `<dir>/{lifecycle}/{class}/yyyy-mm-dd-topic.md`, lifecycle in proposed | implemented |
 * rejected | archived, class from a closed set. A centralized INDEX file is rejected anywhere in
 * the tree. Translations (`topic.zh.md`) must have their primary sibling and skip format checks.
 * Optional `Touches:` and `Supersedes:` header fields enable index-free task projection
 * (`--for-paths`, `--for-base`, `--json`) and require notes superseded by implemented/archived
 * notes to move into `archived/`. With `--base <ref>`, relative to the merge-base of the ref and
 * HEAD, files under `archived/` must be unchanged and files under `rejected/` may only be added
 * or deleted unless `--allow-frozen-change` is passed. Zero dependencies; Node.js >= 24.
 *
 * Exit codes: 0 valid, 1 violations found, 2 usage or environment error.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

const VERSION = '1.5.0'
const HELP = `Usage: node verify-agent-notes.mjs [--root <dir>] [--dir <notes-dir>] [--classes <a,b,...>]
         [--warn-words <n>] [--base <git-ref> [--allow-frozen-change]]
         [--for-paths <repo-path>... | --for-base <git-ref>] [--json]

Verify Agent Notes (decision records) under .agents/notes/ and project active notes by path.

Options:
  --root <dir>              Repository root (default: cwd).
  --dir <path>              Notes directory relative to --root (default: .agents/notes).
  --classes <list>          Comma-separated closed set of class folders
                            (default: feature,bug-fix,simplification,architecture,process,testing).
  --warn-words <n>          Warn on stderr (still exit 0) when a live note under proposed/ or
                            implemented/ (including translations) exceeds <n> CJK-aware words.
                            Use verify-doc-budgets.mjs glob ceilings for hard caps.
  --base <git-ref>          Also fail when, relative to the merge-base of <git-ref> and HEAD, a
                            file under archived/ was modified, renamed, or deleted (archived notes
                            are frozen), or a file under rejected/ was modified (rejected notes
                            may only be added or deleted).
  --allow-frozen-change     With --base, report frozen-note changes without failing. Never waives
                            format, date, section, supersession, or index violations.
  --for-paths <path>...     Query active notes (proposed, implemented, rejected) whose Touches:
                            globs match any given repository-relative path (validates notes first).
  --for-base <git-ref>      Query active notes matching paths changed since merge-base(<git-ref>,
                            HEAD) through the working tree (validates notes first).
  --json                    Emit machine-readable JSON for --for-paths or --for-base.
  --version                 Print the version.
  -h, --help                Show this help.

Checks:
  - path is {lifecycle}/{class}/yyyy-mm-dd-kebab-topic.md with a real, non-future date
  - no INDEX file anywhere in the notes tree (it serializes parallel branches)
  - line 1 "# Agent Note: <title>", line 2 blank, line 3 "Status:" matching the lifecycle
      proposed     -> Status: proposed
      implemented  -> Status: implemented
      rejected     -> Status: rejected — <one-line reason>
      archived     -> Status: implemented, then line 4 "Archived: yyyy-mm-dd"
  - optional header lines before the blank line preceding "## Problem":
      Touches: <comma-separated relative globs/paths>
      Supersedes: <comma-separated primary note filenames>
  - implemented/archived notes superseding another note require the target to live in archived/;
    proposed notes may supersede only implemented/ or archived/ notes; cycles are rejected
  - archived notes carry a real "Archived:" date
  - body opens with "## Problem"; required sections per lifecycle, each with visible
    content that is not only an HTML comment or a bare TODO/TBD
  - headings and the Status line are English; section bodies may use any language
  - no .markdown (or other Markdown extension) files where notes live
  - implemented/archived notes contain no Proposal, Plan, Migration plan,
    Acceptance criteria, or Open questions section

Exit codes: 0 ok, 1 violations, 2 usage or environment error.`

const LIFECYCLES = ['proposed', 'implemented', 'rejected', 'archived']
const LIVE_LIFECYCLES = new Set(['proposed', 'implemented'])
const ACTIVE_LIFECYCLES = new Set(['proposed', 'implemented', 'rejected'])
const LIFECYCLE_ORDER = { implemented: 0, proposed: 1, rejected: 2 }
const LIFECYCLE_AUTHORITY = {
  implemented: 'active-constraint',
  proposed: 'unshipped-proposal',
  rejected: 'rejected-option',
}
const AUTHORITY_TAG = {
  implemented: 'ACTIVE',
  proposed: 'PROPOSAL — not yet active',
  rejected: 'REJECTED — do not re-propose without new evidence',
}
const DEFAULT_CLASSES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing']
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu
const CJK_PUNCTUATION_ONLY = /^[\u3000-\u303f\uff00-\uff65]+$/u
const GUIDE_FILE = /^(?:README|AGENTS|CLAUDE)(?:\.[A-Za-z]{2}(?:-[A-Za-z]{2,4})?)?\.md$/u
const INDEX_FILE = /^index\.(?:md|markdown|json|ya?ml|txt)$/iu
const OTHER_MARKDOWN = /\.(?:markdown|mdown|mkdn|mkd|mdx)$/iu
const PLACEHOLDER_ONLY = /^(?:[\s\-*+>:.()[\]#]|\d+\.|TODO|TBD|FIXME)*$/iu
const NOTE_FILE = /^(\d{4})-(\d{2})-(\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)(\.[A-Za-z]{2}(?:-[A-Za-z]{2,4})?)?\.md$/u
const REQUIRED = {
  proposed: ['Problem', 'Proposal', 'Alternatives considered', 'Acceptance criteria', 'Risks'],
  implemented: ['Problem', 'Decision', 'Alternatives considered', 'Consequences'],
  rejected: ['Problem', 'Proposal', 'Alternatives considered'],
  archived: ['Problem', 'Decision', 'Alternatives considered', 'Consequences'],
}
const BANNED_SHIPPED = /^(?:Proposal|Plan|Migration plan|Acceptance criteria|Open questions)\b/iu
const STATUS = {
  proposed: /^Status: proposed$/u,
  implemented: /^Status: implemented$/u,
  rejected: /^Status: rejected (?:—|--|-) \S.*$/u,
  archived: /^Status: implemented$/u,
}
const STATUS_TEXT = {
  proposed: 'Status: proposed',
  implemented: 'Status: implemented',
  rejected: 'Status: rejected — <one-line reason>',
  archived: 'Status: implemented',
}

class UsageError extends Error {}

function countWords(text) {
  return text
    .replace(CJK, ' x ')
    .split(/\s+/u)
    .filter(token => token.length > 0 && !CJK_PUNCTUATION_ONLY.test(token))
    .length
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

function splitTopLevelCommas(raw) {
  const parts = []
  let current = ''
  let depth = 0
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]
    if (char === '{') depth++
    else if (char === '}' && depth > 0) depth--
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current.trim())
  return parts
}

function validateRelPath(value, what) {
  if (typeof value !== 'string' || value.length === 0) throw new UsageError(`${what} must be a non-empty path string`)
  if (isAbsolute(value) || value.startsWith('/') || value.includes('\\')) {
    throw new UsageError(`${what}: path must be a relative forward-slash path inside --root, got ${JSON.stringify(value)}`)
  }
  const rawSegments = value.split('/')
  if (rawSegments.includes('..')) {
    throw new UsageError(`${what}: path must stay inside --root, got ${JSON.stringify(value)}`)
  }
  const normalized = rawSegments.filter(seg => seg.length > 0 && seg !== '.').join('/')
  if (normalized.length === 0) throw new UsageError(`${what}: invalid path ${JSON.stringify(value)}`)
  return normalized
}

function parsePositiveInt(value, flag) {
  if (value === undefined || !/^[1-9]\d*$/u.test(value)) {
    throw new UsageError(`${flag} requires a positive integer, got ${value === undefined ? 'nothing' : value}`)
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`${flag} exceeds safe integer range: ${value}`)
  return parsed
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
        dir: { type: 'string' },
        classes: { type: 'string' },
        'warn-words': { type: 'string' },
        base: { type: 'string' },
        'allow-frozen-change': { type: 'boolean' },
        'for-paths': { type: 'string', multiple: true },
        'for-base': { type: 'string' },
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
    dir: '.agents/notes',
    classes: DEFAULT_CLASSES,
    warnWords: undefined,
    base: undefined,
    allowFrozenChange: false,
    forPaths: [],
    hasForPaths: false,
    forBase: undefined,
    json: false,
    help: false,
    version: false,
  }
  let inForPaths = false
  for (const tok of parsed.tokens) {
    if (tok.kind === 'positional' && inForPaths) {
      options.forPaths.push(validateRelPath(tok.value, '--for-paths'))
      continue
    }
    if (tok.kind !== 'option') throw new UsageError(`unknown argument: ${tok.value ?? '--'}`)
    inForPaths = false
    if (tok.name === 'help') options.help = true
    else if (tok.name === 'version') options.version = true
    else if (tok.name === 'allow-frozen-change') options.allowFrozenChange = true
    else if (tok.name === 'json') options.json = true
    else if (tok.name === 'warn-words') options.warnWords = parsePositiveInt(tok.value, '--warn-words')
    else if (tok.name === 'for-paths') {
      options.hasForPaths = true
      if (tok.value.startsWith('-')) throw new UsageError(`--for-paths requires a value, not an option: ${tok.value}`)
      options.forPaths.push(validateRelPath(tok.value, '--for-paths'))
      inForPaths = true
    } else if (tok.name === 'base' || tok.name === 'for-base') {
      if (tok.value.startsWith('-')) throw new UsageError(`${tok.rawName} must name a commit, not an option: ${tok.value}`)
      if (tok.name === 'for-base') options.forBase = tok.value
      else options.base = tok.value
    } else if (tok.name === 'classes') {
      options.classes = tok.value.split(',').map(item => item.trim()).filter(Boolean)
      if (options.classes.length === 0) throw new UsageError('--classes must name at least one class')
    } else options[tok.name] = tok.value
  }
  if (options.allowFrozenChange && options.base === undefined) {
    throw new UsageError('--allow-frozen-change only applies with --base')
  }
  if (options.hasForPaths && options.forBase !== undefined) {
    throw new UsageError('choose one query mode: --for-paths or --for-base')
  }
  if ((options.hasForPaths || options.forBase !== undefined) && (options.base !== undefined || options.allowFrozenChange)) {
    throw new UsageError('--for-paths and --for-base cannot be combined with --base or --allow-frozen-change')
  }
  if (options.json && !options.hasForPaths && options.forBase === undefined) {
    throw new UsageError('--json only applies with --for-paths or --for-base')
  }
  return options
}

function checkDate(year, month, day) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  const valid = date.getUTCFullYear() === Number(year)
    && date.getUTCMonth() === Number(month) - 1
    && date.getUTCDate() === Number(day)
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000
  return { valid, future: valid && date.getTime() > tomorrow }
}

/** Lines outside fenced code blocks, with HTML comments blanked, and their 1-based line numbers. */
function proseLines(lines) {
  const result = []
  let fence
  let inComment = false
  lines.forEach((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = undefined
      return
    }
    if (marker && !inComment) {
      fence = marker[1]
      return
    }
    let visible = ''
    let rest = line
    while (rest.length > 0) {
      if (inComment) {
        const end = rest.indexOf('-->')
        if (end === -1) {
          rest = ''
          break
        }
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
    result.push({ text: visible, number: index + 1 })
  })
  return result
}

function checkFormat(text, lifecycle, fileName, fail) {
  const lines = text.split(/\r?\n/u)
  const titleMatch = /^# Agent Note: (\S.*)$/u.exec(lines[0] ?? '')
  if (!titleMatch) fail('line 1 must be "# Agent Note: <title>"')
  if ((lines[1] ?? '') !== '') fail('line 2 must be blank')
  if (!STATUS[lifecycle].test(lines[2] ?? '')) fail(`line 3 must be "${STATUS_TEXT[lifecycle]}" for a note under ${lifecycle}/`)
  if (lifecycle === 'archived') {
    const archived = /^Archived: (\d{4})-(\d{2})-(\d{2})$/u.exec(lines[3] ?? '')
    if (!archived) fail('line 4 of an archived note must be "Archived: yyyy-mm-dd"')
    else {
      const date = checkDate(archived[1], archived[2], archived[3])
      if (!date.valid || date.future) fail(`line 4: ${archived[1]}-${archived[2]}-${archived[3]} is not a real, non-future archive date`)
    }
  }

  let metaEnd = lifecycle === 'archived' ? 4 : 3
  const seenMeta = new Set()
  const touches = []
  const touchRegexes = []
  const supersedes = []
  while (metaEnd < lines.length && lines[metaEnd] !== '') {
    const line = lines[metaEnd]
    if (/^##\s/u.test(line)) {
      fail(`line ${metaEnd + 1}: expected a blank line before "${line.trim()}"`)
      break
    }
    const meta = /^([A-Za-z][A-Za-z0-9 -]*):(.*)$/u.exec(line)
    if (!meta) {
      fail(`line ${metaEnd + 1}: unexpected header line before "## Problem" (expected blank line or Touches:/Supersedes:)`)
      metaEnd++
      continue
    }
    const key = meta[1].trim()
    const rawValue = meta[2]
    if (key === 'Touches') {
      if (seenMeta.has('Touches')) fail(`line ${metaEnd + 1}: duplicate "Touches:" header`)
      else {
        seenMeta.add('Touches')
        const parts = splitTopLevelCommas(rawValue)
        if (rawValue.trim() === '' || parts.some(item => item.length === 0)) {
          fail(`line ${metaEnd + 1}: "Touches:" requires one or more comma-separated globs or paths`)
        } else {
          for (const part of parts) {
            try {
              const canonical = validateRelPath(part, 'Touches')
              const regex = compileGlob(canonical)
              if (!touches.includes(canonical)) {
                touches.push(canonical)
                touchRegexes.push(regex)
              }
            } catch (error) {
              if (error instanceof UsageError) fail(`line ${metaEnd + 1}: ${error.message}`)
              else throw error
            }
          }
        }
      }
    } else if (key === 'Supersedes') {
      if (seenMeta.has('Supersedes')) fail(`line ${metaEnd + 1}: duplicate "Supersedes:" header`)
      else {
        seenMeta.add('Supersedes')
        const parts = rawValue.split(',').map(item => item.trim())
        if (rawValue.trim() === '' || parts.some(item => item.length === 0)) {
          fail(`line ${metaEnd + 1}: "Supersedes:" requires one or more comma-separated primary note filenames`)
        } else {
          for (const part of parts) {
            const match = NOTE_FILE.exec(part)
            if (!match || match[5]) {
              fail(`line ${metaEnd + 1}: "Supersedes:" entry "${part}" must be a primary note filename (yyyy-mm-dd-kebab-topic.md)`)
            } else if (part === fileName) {
              fail(`line ${metaEnd + 1}: a note cannot supersede itself (${part})`)
            } else if (!supersedes.includes(part)) {
              supersedes.push(part)
            }
          }
        }
      }
    } else if (key !== 'Status') {
      fail(`line ${metaEnd + 1}: unrecognized header metadata "${key}:" (supported: Touches, Supersedes)`)
    }
    metaEnd++
  }

  const prose = proseLines(lines)
  const statusLines = prose.filter(line => line.text.startsWith('Status:'))
  if (statusLines.length > 1) fail(`only line 3 may start with "Status:" (also found on line ${statusLines[1].number})`)

  const headings = prose.filter(line => /^## /u.test(line.text)).map(line => ({ ...line, title: line.text.slice(3).trim() }))
  if (headings.length === 0 || headings[0].title !== 'Problem') fail('the body must open with "## Problem"')
  else {
    for (const line of prose) {
      if (line.number > metaEnd + 1 && line.number < headings[0].number && line.text.trim() !== '') {
        fail(`line ${line.number}: unexpected text before "## Problem"`)
      }
    }
  }
  const seen = new Set()
  for (const heading of headings) {
    if (seen.has(heading.title)) fail(`duplicate section "## ${heading.title}" on line ${heading.number}`)
    seen.add(heading.title)
  }
  for (const required of REQUIRED[lifecycle]) {
    if (!seen.has(required)) fail(`missing required section "## ${required}" for a note under ${lifecycle}/`)
  }
  if (lifecycle === 'implemented' || lifecycle === 'archived') {
    for (const heading of headings.filter(item => BANNED_SHIPPED.test(item.title))) {
      fail(`"## ${heading.title}" (line ${heading.number}) is plan language; a shipped note states the present-tense Decision and Consequences`)
    }
  }

  const coreTitles = (lifecycle === 'proposed' || lifecycle === 'rejected')
    ? new Set(['Proposal', 'Alternatives considered'])
    : new Set(['Decision', 'Alternatives considered'])
  let coreStartLine = null
  let coreEndLine = null
  for (const [index, heading] of headings.entries()) {
    const next = headings[index + 1]
    const sectionEnd = next ? next.number - 1 : lines.length
    if (coreTitles.has(heading.title)) {
      coreStartLine = coreStartLine === null ? heading.number : Math.min(coreStartLine, heading.number)
      coreEndLine = coreEndLine === null ? sectionEnd : Math.max(coreEndLine, sectionEnd)
    }
    if (!REQUIRED[lifecycle].includes(heading.title)) continue
    const body = prose
      .filter(line => line.number > heading.number && (next === undefined || line.number < next.number))
      .map(line => line.text.trim())
      .filter(Boolean)
    if (body.length === 0) {
      fail(`"## ${heading.title}" is empty${heading.title === 'Alternatives considered' ? '; record each genuine alternative and why it lost' : ''}`)
    } else if (PLACEHOLDER_ONLY.test(body.join(' '))) {
      fail(`"## ${heading.title}" holds only a placeholder (TODO/TBD); write the content or leave the note in proposed/`)
    }
  }
  const coreWords = coreStartLine !== null ? countWords(lines.slice(coreStartLine - 1, coreEndLine).join('\n')) : 0

  return {
    title: titleMatch ? titleMatch[1].trim() : '',
    status: lines[2] ?? '',
    touches,
    touchRegexes,
    supersedes,
    words: countWords(text),
    bytes: Buffer.byteLength(text, 'utf8'),
    coreWords,
    coreStartLine,
    coreEndLine,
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

/** Resolve --base to the merge-base of the ref and HEAD, so a stale branch is not blamed for later base commits. */
function resolveBase(root, ref) {
  let inside
  try {
    inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    if (error.code === 'ENOENT') throw new UsageError('--base needs git, which is not installed or not on PATH')
    const stderr = String(error.stderr ?? '').trim()
    if (/not a git repository/iu.test(stderr)) throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
    throw new UsageError(`git rev-parse failed: ${stderr || error.message}`)
  }
  if (inside !== 'true') throw new UsageError(`--base needs a Git work tree; ${root} is not one`)
  let oid
  try {
    oid = execFileSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    throw new UsageError(`--base ${ref} does not name a commit (fetch it first, e.g. git fetch origin)`)
  }
  return git(root, ['merge-base', oid, 'HEAD']).trim()
}

/** Frozen-note violations: archived/ allows only additions; rejected/ allows additions and deletions. */
function listFrozenChanges(root, notesDir, mergeBase) {
  const pathspec = name => relative(root, join(notesDir, name)) || '.'
  const fields = git(root, ['diff', '--name-status', '--no-renames', '--no-ext-diff', '--relative', '-z', mergeBase, '--', pathspec('archived'), pathspec('rejected')]).split('\0')
  const changes = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]]
    const lifecycle = relative(notesDir, join(root, path)).split(/[\\/]/u)[0]
    if (status === 'A') continue
    if (lifecycle === 'rejected' && status === 'D') continue
    changes.push({ status, path, lifecycle })
  }
  return changes
}

function collectWorkingTreeChanges(root, ref) {
  const mergeBase = resolveBase(root, ref)
  const diffTokens = git(root, ['diff', '--name-status', '--no-ext-diff', '-z', mergeBase]).split('\0')
  const changed = new Set()
  for (let i = 0; i < diffTokens.length;) {
    const status = diffTokens[i++]
    if (!status) break
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = diffTokens[i++]
      const newPath = diffTokens[i++]
      if (oldPath) changed.add(oldPath)
      if (newPath) changed.add(newPath)
    } else {
      const path = diffTokens[i++]
      if (path) changed.add(path)
    }
  }
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  for (const path of untracked) {
    if (path) changed.add(path)
  }
  return [...changed].sort()
}

function checkSupersedes(notesDirLabel, primaryNotes, notesByFilename, errors) {
  for (const note of primaryNotes) {
    for (const targetName of note.supersedes) {
      const target = notesByFilename.get(targetName)
      if (!target) {
        errors.push(`${note.relPath}: Supersedes target "${targetName}" not found under ${notesDirLabel}`)
        continue
      }
      if (note.lifecycle === 'implemented' || note.lifecycle === 'archived') {
        if (target.lifecycle !== 'archived') {
          errors.push(`${note.relPath}: supersedes ${target.relPath} (still in ${target.lifecycle}/); move ${targetName} to archived/ with "Archived: yyyy-mm-dd" so obsolete decisions leave active memory`)
        }
      } else if (note.lifecycle === 'proposed') {
        if (target.lifecycle !== 'implemented' && target.lifecycle !== 'archived') {
          errors.push(`${note.relPath}: proposed note cannot supersede ${target.relPath} (${target.lifecycle}/); only implemented/ or archived/ notes can be superseded`)
        }
      }
    }
  }

  const state = new Map()
  const stack = []
  const reportedCycles = new Set()
  const visit = (note) => {
    state.set(note.fileName, 1)
    stack.push(note.fileName)
    for (const targetName of note.supersedes) {
      const target = notesByFilename.get(targetName)
      if (!target) continue
      const targetState = state.get(target.fileName) ?? 0
      if (targetState === 1) {
        const start = stack.indexOf(target.fileName)
        const cycle = [...stack.slice(start), target.fileName].join(' -> ')
        if (!reportedCycles.has(cycle)) {
          reportedCycles.add(cycle)
          errors.push(`${note.relPath}: Supersedes cycle detected: ${cycle}`)
        }
      } else if (targetState === 0) {
        visit(target)
      }
    }
    stack.pop()
    state.set(note.fileName, 2)
  }
  for (const note of primaryNotes) {
    if ((state.get(note.fileName) ?? 0) === 0 && note.supersedes.length > 0) visit(note)
  }
}

function main() {
  const options = readCliOptions(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.version) {
    console.log(`verify-agent-notes (sustainable-engineering) ${VERSION}`)
    return 0
  }
  const root = resolve(options.root)
  const notesDir = resolve(root, options.dir)
  if (!existsSync(notesDir) || !lstatSync(notesDir).isDirectory()) {
    throw new UsageError(`notes directory not found: ${relative(root, notesDir) || notesDir}`)
  }
  const classes = new Set(options.classes)
  const errors = []
  const warnings = []
  const primaryNotes = []
  const notesByFilename = new Map()
  let noteCount = 0
  const label = path => relative(root, path).split(sep).join('/')
  const notesDirLabel = label(notesDir) || '.'

  const walkIndex = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walkIndex(path)
      else if (INDEX_FILE.test(entry.name)) {
        errors.push(`${label(path)}: centralized index files are banned; the path {lifecycle}/{class}/date-topic.md is the index`)
      }
    }
  }
  walkIndex(notesDir)

  for (const top of readdirSync(notesDir, { withFileTypes: true })) {
    if (top.name.startsWith('.') || INDEX_FILE.test(top.name)) continue
    const topPath = join(notesDir, top.name)
    if (!top.isDirectory()) {
      if (!GUIDE_FILE.test(top.name)) errors.push(`${label(topPath)}: notes live under {lifecycle}/{class}/; only README/AGENTS/CLAUDE guides sit at the top level`)
      continue
    }
    if (!LIFECYCLES.includes(top.name)) {
      errors.push(`${label(topPath)}: unknown lifecycle folder; expected one of ${LIFECYCLES.join(', ')}`)
      continue
    }
    const lifecycle = top.name
    for (const second of readdirSync(topPath, { withFileTypes: true })) {
      if (second.name.startsWith('.') || INDEX_FILE.test(second.name)) continue
      const classPath = join(topPath, second.name)
      if (!second.isDirectory()) {
        if (!GUIDE_FILE.test(second.name)) errors.push(`${label(classPath)}: notes live one level deeper, under ${lifecycle}/{class}/`)
        continue
      }
      if (!classes.has(second.name)) {
        errors.push(`${label(classPath)}: unknown class folder; expected one of ${[...classes].join(', ')} (extend --classes and your notes README together)`)
        continue
      }
      const className = second.name
      const files = readdirSync(classPath, { withFileTypes: true })
      const names = new Set(files.map(file => file.name))
      for (const file of files) {
        const path = join(classPath, file.name)
        if (file.name.startsWith('.') || INDEX_FILE.test(file.name)) continue
        if (file.isDirectory()) {
          errors.push(`${label(path)}: nested folders are not allowed below {lifecycle}/{class}/`)
          continue
        }
        if (OTHER_MARKDOWN.test(file.name)) {
          errors.push(`${label(path)}: notes use the .md extension`)
          continue
        }
        if (!file.name.endsWith('.md') || GUIDE_FILE.test(file.name)) continue
        const match = NOTE_FILE.exec(file.name)
        if (!match) {
          errors.push(`${label(path)}: filename must be yyyy-mm-dd-kebab-case-topic.md`)
          continue
        }
        const [, year, month, day, topic, language] = match
        const date = checkDate(year, month, day)
        if (!date.valid) errors.push(`${label(path)}: ${year}-${month}-${day} is not a real date`)
        else if (date.future) errors.push(`${label(path)}: date ${year}-${month}-${day} is in the future; use the date the topic was first proposed`)
        const text = readFileSync(path, 'utf8')
        if (options.warnWords !== undefined && LIVE_LIFECYCLES.has(lifecycle)) {
          const words = countWords(text)
          if (words > options.warnWords) {
            warnings.push(`${label(path)}: ${words} words exceeds --warn-words ${options.warnWords} (keep notes focused on one decision, not logs or task trackers)`)
          }
        }
        if (language) {
          const primary = `${year}-${month}-${day}-${topic}.md`
          if (!names.has(primary)) errors.push(`${label(path)}: translation has no primary note ${primary} beside it`)
          continue
        }
        noteCount++
        const relPath = label(path)
        const meta = checkFormat(text, lifecycle, file.name, message => errors.push(`${relPath}: ${message}`))
        const record = { fileName: file.name, relPath, lifecycle, className, ...meta }
        primaryNotes.push(record)
        const existing = notesByFilename.get(file.name)
        if (existing) {
          errors.push(`${relPath}: duplicate primary note filename "${file.name}" (also at ${existing.relPath})`)
        } else {
          notesByFilename.set(file.name, record)
        }
      }
    }
  }

  checkSupersedes(notesDirLabel, primaryNotes, notesByFilename, errors)

  if (options.base !== undefined) {
    const mergeBase = resolveBase(root, options.base)
    const frozenChanges = listFrozenChanges(root, notesDir, mergeBase)
    if (frozenChanges.length > 0 && options.allowFrozenChange) {
      console.log('verify-agent-notes: frozen-note changes allowed by --allow-frozen-change (justify them in the pull request):')
      for (const { status, path } of frozenChanges) console.log(`  ${status} ${path}`)
    } else {
      for (const { status, path, lifecycle } of frozenChanges) {
        errors.push(lifecycle === 'rejected'
          ? `${path}: rejected notes are frozen proposals, but this change modifies it (relative to ${options.base}); delete it or write a new note`
          : `${path}: archived notes are frozen, but this change ${status === 'D' ? 'deletes' : 'modifies'} it (relative to ${options.base})`)
      }
    }
  }

  if (warnings.length > 0) {
    console.warn(`verify-agent-notes warning (${warnings.length} oversized live note(s)):`)
    for (const warning of warnings) console.warn(`  ${warning}`)
  }
  if (errors.length > 0) {
    console.error(`verify-agent-notes failed (${errors.length} problem(s)):`)
    for (const error of errors) console.error(`  ${error}`)
    return 1
  }

  if (options.hasForPaths || options.forBase !== undefined) {
    const mode = options.forBase !== undefined ? 'for-base' : 'for-paths'
    const targetPaths = options.forBase !== undefined
      ? collectWorkingTreeChanges(root, options.forBase)
      : [...new Set(options.forPaths)].sort()
    const activeNotes = primaryNotes.filter(note => ACTIVE_LIFECYCLES.has(note.lifecycle))
    const pendingBy = new Map()
    for (const note of activeNotes) {
      if (note.lifecycle !== 'proposed') continue
      for (const targetName of note.supersedes) {
        const list = pendingBy.get(targetName) ?? []
        list.push(note.relPath)
        pendingBy.set(targetName, list)
      }
    }
    const matchedNotes = activeNotes
      .filter(note => note.touchRegexes.length > 0)
      .map((note) => {
        const matchedPaths = targetPaths.filter(p => note.touchRegexes.some(re => re.test(p)))
        if (matchedPaths.length === 0) return null
        const matchedTouches = note.touches.filter((glob, idx) => targetPaths.some(p => note.touchRegexes[idx].test(p)))
        const pendingList = pendingBy.get(note.fileName)
        return {
          path: note.relPath,
          lifecycle: note.lifecycle,
          authority: LIFECYCLE_AUTHORITY[note.lifecycle],
          class: note.className,
          title: note.title,
          status: note.status,
          words: note.words,
          bytes: note.bytes,
          coreWords: note.coreWords,
          coreStartLine: note.coreStartLine,
          coreEndLine: note.coreEndLine,
          matchedPaths,
          matchedTouches,
          touches: note.touches,
          supersedes: note.supersedes,
          pendingSupersessionBy: pendingList ? [...pendingList].sort().join(', ') : null,
        }
      })
      .filter(Boolean)
      .sort((a, b) => (LIFECYCLE_ORDER[a.lifecycle] - LIFECYCLE_ORDER[b.lifecycle]) || a.path.localeCompare(b.path))
    const totalWords = matchedNotes.reduce((sum, note) => sum + note.words, 0)
    const totalBytes = matchedNotes.reduce((sum, note) => sum + note.bytes, 0)
    const coreWords = matchedNotes.reduce((sum, note) => sum + note.coreWords, 0)
    const untaggedActiveNotes = activeNotes.filter(note => note.touches.length === 0).length
    if (options.json) {
      console.log(JSON.stringify({ mode, targetPaths, totalWords, totalBytes, coreWords, untaggedActiveNotes, matchedNotes }, null, 2))
    } else {
      console.log(`verify-agent-notes (${mode}, L2 candidates — read #decision or #proposal + #alternatives-considered first; proposals are not active rules): ${matchedNotes.length} candidate(s) (core ${coreWords}w, full ${totalWords}w / ${totalBytes}B)`)
      if (targetPaths.length === 0) console.log('No working-tree changes relative to merge-base.')
      for (const note of matchedNotes) {
        const pending = note.pendingSupersessionBy ? ` [pendingSupersessionBy: ${note.pendingSupersessionBy}]` : ''
        const reason = note.lifecycle === 'rejected'
          ? (/^Status:\s*rejected\s*(?:—|--|-)\s*(.*)$/u.exec(note.status)?.[1] ?? '')
          : ''
        const suffix = reason ? ` — reason: ${reason}` : ''
        const previewPaths = note.matchedPaths.length > 3
          ? `${note.matchedPaths.slice(0, 3).join(', ')} (+${note.matchedPaths.length - 3} more)`
          : note.matchedPaths.join(', ')
        const coreMeta = note.coreStartLine !== null
          ? `core L${note.coreStartLine}-L${note.coreEndLine} ${note.coreWords}w, `
          : ''
        console.log(`  [${note.lifecycle}/${note.class} | ${AUTHORITY_TAG[note.lifecycle]}] ${note.path} — ${note.title}${suffix} (${coreMeta}full ${note.words}w / ${note.bytes}B; via ${note.matchedTouches.join(', ')}; matched: ${previewPaths})${pending}`)
      }
      if (untaggedActiveNotes > 0) {
        console.log(`note: ${untaggedActiveNotes} active note(s) lack Touches:; also search untagged decisions with rg -l -i "<term>" .agents/notes/{implemented,rejected,proposed} | xargs head -n 3`)
      }
    }
    return 0
  }

  console.log(`verify-agent-notes: ${noteCount} note(s) valid under ${notesDirLabel}.`)
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`verify-agent-notes: ${error.message}\nRun with --help for usage.`)
    process.exitCode = 2
  } else throw error
}
