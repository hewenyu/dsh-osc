import assert from 'node:assert/strict'
import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { commitAll, git, implemented, NOTES, read, run, sandbox, TEMPLATES, write } from './helpers.mjs'

const archivedNote = (title, date = '2026-01-10') => implemented(title).replace('Status: implemented\n', `Status: implemented\nArchived: ${date}\n`)
const proposed = `# Agent Note: Split the worker pool

Status: proposed

## Problem

Jobs starve.

## Proposal

Split the pool by job class.

## Alternatives considered

- **Raise the pool size.** Rejected: starvation is about ordering, not capacity.

## Acceptance criteria

Short jobs finish within 1s under load.

## Risks

More configuration.
`
const rejectedNote = proposed
  .replace('Status: proposed', 'Status: rejected — the shared release train outweighs build time')
  .replace('Split the worker pool', 'Split the monorepo')

function notesTree(dir) {
  write(dir, `${NOTES}/README.md`, '# Agent Notes\n')
  write(dir, `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.md`, implemented())
  write(dir, `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.zh.md`, '# Agent Note: 统一配置加载\n')
  write(dir, `${NOTES}/proposed/feature/2026-02-01-split-worker-pool.md`, proposed)
  write(dir, `${NOTES}/rejected/process/2026-02-02-monorepo-split.md`, rejectedNote)
}

describe('verify-agent-notes', () => {
  it('passes a valid tree with proposed, implemented, rejected, and a translation', (t) => {
    const dir = sandbox(t)
    notesTree(dir)
    const result = run('verify-agent-notes.mjs', [], dir)
    assert.equal(result.code, 0, result.err)
    assert.match(result.out, /3 note\(s\) valid/u)
  })

  it('accepts the shipped note templates', (t) => {
    const dir = sandbox(t)
    for (const lifecycle of ['proposed', 'implemented', 'rejected']) {
      const text = readFileSync(join(TEMPLATES, `agent-note-${lifecycle}.md`), 'utf8')
      write(dir, `${NOTES}/${lifecycle}/process/2026-03-01-template-${lifecycle}.md`, text)
    }
    const result = run('verify-agent-notes.mjs', [], dir)
    assert.equal(result.code, 0, result.err)
  })

  it('accepts any-language section bodies under English headings', (t) => {
    const dir = sandbox(t)
    notesTree(dir)
    write(dir, `${NOTES}/implemented/process/2026-01-08-chinese-body.md`, implemented('中文正文').replace('Two loaders disagreed on defaults.', '两个加载器的默认值不一致。'))
    assert.equal(run('verify-agent-notes.mjs', [], dir).code, 0)
  })

  const hollow = (section, body) => implemented().replace(new RegExp(`(## ${section}\\n\\n)[^\\n]*\\n`, 'u'), `$1${body}\n`)
  const negatives = [
    ['a missing Alternatives considered section', d => write(d, `${NOTES}/implemented/process/2026-01-06-no-alts.md`, implemented().replace(/## Alternatives considered\n\n.*\n\n/u, '')), /missing required section "## Alternatives considered"/u],
    ['an empty Alternatives considered section', d => write(d, `${NOTES}/implemented/process/2026-01-06-empty-alts.md`, implemented().replace(/(## Alternatives considered\n\n).*\n/u, '$1')), /"## Alternatives considered" is empty/u],
    ['an empty Decision section', d => write(d, `${NOTES}/implemented/process/2026-01-06-empty-decision.md`, hollow('Decision', '')), /"## Decision" is empty/u],
    ['an empty Consequences section', d => write(d, `${NOTES}/implemented/process/2026-01-06-empty-consequences.md`, implemented().replace(/(## Consequences\n\n).*\n/u, '$1')), /"## Consequences" is empty/u],
    ['an Alternatives section holding only "- TBD"', d => write(d, `${NOTES}/implemented/process/2026-01-06-tbd-alts.md`, hollow('Alternatives considered', '- TBD')), /"## Alternatives considered" holds only a placeholder/u],
    ['a Problem section holding only "TODO:"', d => write(d, `${NOTES}/implemented/process/2026-01-06-todo-problem.md`, hollow('Problem', 'TODO:')), /"## Problem" holds only a placeholder/u],
    ['an Alternatives section holding only an HTML comment', d => write(d, `${NOTES}/implemented/process/2026-01-06-comment-alts.md`, hollow('Alternatives considered', '<!-- TODO alternatives -->')), /"## Alternatives considered" is empty/u],
    ['a proposed Risks section hidden in a multi-line comment', d => write(d, `${NOTES}/proposed/process/2026-01-06-hidden-risks.md`, proposed.replace('More configuration.', '<!--\nMore configuration.\n-->')), /"## Risks" is empty/u],
    ['a centralized INDEX.md', d => write(d, `${NOTES}/INDEX.md`, '# Index\n'), /centralized index files are banned/u],
    ['a Status line that disagrees with the folder', d => write(d, `${NOTES}/implemented/process/2026-01-06-wrong-status.md`, implemented().replace('Status: implemented', 'Status: proposed')), /line 3 must be "Status: implemented"/u],
    ['plan language in an implemented note', d => write(d, `${NOTES}/implemented/process/2026-01-06-spec-speak.md`, `${implemented()}\n## Migration plan\n\nStep 1.\n`), /"## Migration plan".*plan language/u],
    ['a rejected note without a reason', d => write(d, `${NOTES}/rejected/process/2026-01-06-no-reason.md`, proposed.replace('Status: proposed', 'Status: rejected')), /Status: rejected — <one-line reason>/u],
    ['a filename without a date', d => write(d, `${NOTES}/implemented/process/one-config-loader.md`, implemented()), /filename must be yyyy-mm-dd/u],
    ['an impossible date', d => write(d, `${NOTES}/implemented/process/2026-02-30-bad-date.md`, implemented()), /not a real date/u],
    ['an impossible Archived date', d => write(d, `${NOTES}/archived/process/2026-01-06-bad-archive.md`, archivedNote('Bad archive', '9999-99-99')), /9999-99-99 is not a real, non-future archive date/u],
    ['a .markdown file where notes live', d => write(d, `${NOTES}/implemented/process/2026-01-06-other-extension.markdown`, implemented()), /notes use the \.md extension/u],
    ['an unknown class folder', d => write(d, `${NOTES}/implemented/misc/2026-01-06-x.md`, implemented()), /unknown class folder/u],
    ['a note outside {lifecycle}/{class}/', d => write(d, `${NOTES}/implemented/2026-01-06-flat.md`, implemented()), /one level deeper/u],
    ['a translation without its primary note', d => write(d, `${NOTES}/implemented/process/2026-01-06-orphan.zh.md`, '# x\n'), /has no primary note/u],
    ['a body that does not open with Problem', d => write(d, `${NOTES}/implemented/process/2026-01-06-no-problem.md`, implemented().replace('## Problem', '## Context')), /must open with "## Problem"/u],
  ]
  for (const [name, mutate, expected] of negatives) {
    it(`negative control: rejects ${name}`, (t) => {
      const dir = sandbox(t)
      notesTree(dir)
      mutate(dir)
      const result = run('verify-agent-notes.mjs', [], dir)
      assert.equal(result.code, 1, result.out)
      assert.match(result.err, expected)
    })
  }

  it('ignores headings inside fenced code blocks and keeps prose beside an inline comment', (t) => {
    const dir = sandbox(t)
    notesTree(dir)
    write(dir, `${NOTES}/implemented/process/2026-01-07-fenced.md`, implemented().replace('## Consequences', '```markdown\n## Plan\nStatus: proposed\n```\n\n## Consequences'))
    write(dir, `${NOTES}/implemented/process/2026-01-07-inline-comment.md`, hollow('Decision', '<!-- reviewer: keep --> `config/load` is the only loader.'))
    const result = run('verify-agent-notes.mjs', [], dir)
    assert.equal(result.code, 0, result.err)
  })

  it('supports multi-PR proposals staying proposed until the final slice ships', (t) => {
    const dir = sandbox(t)
    write(dir, `${NOTES}/README.md`, '# Agent Notes\n')
    const proposalPath = `${NOTES}/proposed/architecture/2026-02-01-v2-session-bus.md`
    write(dir, proposalPath, proposed.replace('Split the worker pool', 'Event bus for v2 sessions'))
    write(dir, `${NOTES}/implemented/architecture/2026-02-03-binary-frame-header.md`,
      implemented('Binary frame header for v2 sessions').replace('One read path for configuration.', 'Part of [v2 session bus](../../proposed/architecture/2026-02-01-v2-session-bus.md).'))
    assert.equal(run('verify-agent-notes.mjs', [], dir).code, 0)

    unlinkSync(join(dir, proposalPath))
    write(dir, `${NOTES}/implemented/architecture/2026-02-01-v2-session-bus.md`, implemented('Event bus for v2 sessions'))
    assert.equal(run('verify-agent-notes.mjs', [], dir).code, 0)

    write(dir, `${NOTES}/implemented/architecture/2026-02-01-v2-session-bus.md`, `${implemented('Event bus for v2 sessions')}\n## Acceptance criteria\n\nStill unfinished.\n`)
    const bad = run('verify-agent-notes.mjs', [], dir)
    assert.equal(bad.code, 1)
    assert.match(bad.err, /"## Acceptance criteria".*plan language/u)
  })

  describe('--warn-words', () => {
    it('warns on oversized live notes (including CJK, translations, comments, and code) while exiting 0 and skipping frozen notes', (t) => {
      const dir = sandbox(t)
      notesTree(dir)
      write(dir, `${NOTES}/archived/architecture/2025-12-01-huge-archive.md`, `${archivedNote('Huge archive')}\n${'word '.repeat(200)}\n`)
      write(dir, `${NOTES}/rejected/process/2026-02-02-monorepo-split.md`, `${rejectedNote}\n${'word '.repeat(200)}\n`)
      write(dir, `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.zh.md`, `# Agent Note: 统一配置加载\n\n${'中文'.repeat(60)}\n`)
      write(dir, `${NOTES}/proposed/feature/2026-02-01-split-worker-pool.md`, `${proposed}\n<!-- ${'hidden '.repeat(40)} -->\n\`\`\`txt\n${'code '.repeat(40)}\n\`\`\`\n`)

      const warned = run('verify-agent-notes.mjs', ['--warn-words', '80'], dir)
      assert.equal(warned.code, 0, warned.err)
      assert.match(warned.err, /one-config-loader\.zh\.md: \d+ words exceeds --warn-words 80/u)
      assert.match(warned.err, /split-worker-pool\.md: \d+ words exceeds --warn-words 80/u)
      assert.doesNotMatch(warned.err, /huge-archive\.md/u)
      assert.doesNotMatch(warned.err, /monorepo-split\.md/u)

      const quiet = run('verify-agent-notes.mjs', ['--warn-words', '500'], dir)
      assert.equal(quiet.code, 0, quiet.err)
      assert.equal(quiet.err, '')
    })

    it('negative control: rejects invalid --warn-words values with exit 2', (t) => {
      const dir = sandbox(t)
      notesTree(dir)
      for (const bad of ['0', '-5', '12.5', 'abc', '--base']) {
        const res = run('verify-agent-notes.mjs', ['--warn-words', bad], dir)
        assert.equal(res.code, 2, `expected exit 2 for --warn-words ${bad}`)
      }
      assert.equal(run('verify-agent-notes.mjs', ['--warn-words'], dir).code, 2)
    })
  })

  describe('--base', () => {
    const ARCHIVED = `${NOTES}/archived/architecture/2025-12-01-old-cache.md`
    const REJECTED = `${NOTES}/rejected/process/2026-02-02-monorepo-split.md`
    const seeded = (t) => {
      const dir = sandbox(t)
      notesTree(dir)
      write(dir, ARCHIVED, archivedNote('Old cache'))
      git(dir, 'init', '-q')
      commitAll(dir, 'seed')
      return dir
    }

    it('freezes archived notes: additions pass, edits and deletions fail', (t) => {
      const dir = seeded(t)
      write(dir, `${NOTES}/archived/process/2025-11-01-new-archive.md`, archivedNote('New archive', '2026-01-11'))
      const added = run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir)
      assert.equal(added.code, 0, added.err)
      write(dir, ARCHIVED, `${read(dir, ARCHIVED)}\nEdited later.\n`)
      const edited = run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir)
      assert.equal(edited.code, 1)
      assert.match(edited.err, /archived notes are frozen/u)
      unlinkSync(join(dir, ARCHIVED))
      const deleted = run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir)
      assert.equal(deleted.code, 1)
      assert.match(deleted.err, /deletes it/u)
    })

    it('freezes rejected notes: additions and deletions pass, edits fail', (t) => {
      const dir = seeded(t)
      write(dir, `${NOTES}/rejected/process/2026-02-03-another-rejection.md`, rejectedNote.replace('Split the monorepo', 'Rewrite in Rust'))
      assert.equal(run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir).code, 0)
      write(dir, REJECTED, rejectedNote.replace('Split the pool by job class.', 'Split the pool by job class, now with sharding.'))
      const edited = run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir)
      assert.equal(edited.code, 1)
      assert.match(edited.err, /rejected notes are frozen proposals/u)
      unlinkSync(join(dir, REJECTED))
      const deleted = run('verify-agent-notes.mjs', ['--base', 'HEAD'], dir)
      assert.equal(deleted.code, 0, deleted.err)
    })

    it('compares with the merge-base: a stale branch passes after main archives a note', (t) => {
      const dir = seeded(t)
      git(dir, 'checkout', '-q', '-b', 'topic')
      write(dir, `${NOTES}/implemented/process/2026-01-09-topic-work.md`, implemented('Topic work'))
      commitAll(dir, 'topic work')
      git(dir, 'checkout', '-q', 'main')
      git(dir, 'mv', `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.md`, `${NOTES}/archived/architecture/2026-01-05-one-config-loader.md`)
      write(dir, `${NOTES}/archived/architecture/2026-01-05-one-config-loader.md`, archivedNote('Use one config loader', '2026-02-10'))
      unlinkSync(join(dir, `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.zh.md`))
      commitAll(dir, 'main archives a note')
      git(dir, 'checkout', '-q', 'topic')
      const result = run('verify-agent-notes.mjs', ['--base', 'main'], dir)
      assert.equal(result.code, 0, result.err)
    })

    it('negative control: option-shaped and unknown refs exit 2 (--base --cached cannot hide an edit)', (t) => {
      const dir = seeded(t)
      write(dir, ARCHIVED, `${read(dir, ARCHIVED)}\nEdited later.\n`)
      const option = run('verify-agent-notes.mjs', ['--base', '--cached'], dir)
      assert.equal(option.code, 2)
      assert.match(option.err, /not an option/u)
      assert.equal(run('verify-agent-notes.mjs', ['--base', 'no-such-ref'], dir).code, 2)
    })

    it('--allow-frozen-change waives frozen-note diffs only with --base and never waives format errors', (t) => {
      const dir = seeded(t)
      assert.equal(run('verify-agent-notes.mjs', ['--allow-frozen-change'], dir).code, 2)
      write(dir, ARCHIVED, `${read(dir, ARCHIVED)}\nCorrected link.\n`)
      const allowed = run('verify-agent-notes.mjs', ['--base', 'HEAD', '--allow-frozen-change'], dir)
      assert.equal(allowed.code, 0, allowed.err)
      assert.match(allowed.out, /frozen-note changes allowed by --allow-frozen-change/u)

      write(dir, `${NOTES}/implemented/process/2026-01-12-bad.md`, implemented().replace('## Alternatives considered\n\n- **Keep both loaders.** Rejected: defaults drift.\n\n', ''))
      const stillFails = run('verify-agent-notes.mjs', ['--base', 'HEAD', '--allow-frozen-change'], dir)
      assert.equal(stillFails.code, 1)
      assert.match(stillFails.err, /missing required section "## Alternatives considered"/u)
    })
  })

  it('exits 2 when the notes directory is missing', (t) => {
    const dir = sandbox(t)
    assert.equal(run('verify-agent-notes.mjs', [], dir).code, 2)
  })

  describe('Touches, Supersedes, and query projection', () => {
    const withMeta = (text, metaLines) => text.replace(/^(Status:[^\n]+(?:\nArchived:[^\n]+)?)\n/mu, `$1\n${metaLines.join('\n')}\n`)

    it('projects matching active notes via --for-paths and --for-base (text and JSON), annotating pendingSupersessionBy and omitting archived notes', (t) => {
      const dir = sandbox(t)
      write(dir, `${NOTES}/README.md`, '# Agent Notes\n')
      write(dir, `${NOTES}/archived/architecture/2026-01-01-legacy-cache.md`, withMeta(archivedNote('Legacy cache'), ['Touches: src/cache/**']))
      write(dir, `${NOTES}/implemented/architecture/2026-01-05-one-config-loader.md`, withMeta(implemented('Use one config loader'), [
        'Touches: src/**/*.{ts,tsx}, src/cache/*.ts',
        'Supersedes: 2026-01-01-legacy-cache.md',
      ]))
      write(dir, `${NOTES}/proposed/feature/2026-02-01-split-worker-pool.md`, withMeta(proposed, [
        'Touches: src/config/loader.ts',
        'Supersedes: 2026-01-05-one-config-loader.md',
      ]))
      write(dir, `${NOTES}/rejected/process/2026-02-02-monorepo-split.md`, withMeta(rejectedNote, ['Touches: src/config/**']))
      write(dir, `${NOTES}/implemented/process/2026-01-09-untagged.md`, implemented('Untagged decision'))

      const queried = run('verify-agent-notes.mjs', ['--for-paths', 'src/config/loader.ts', '--json'], dir)
      assert.equal(queried.code, 0, queried.err)
      const data = JSON.parse(queried.out)
      assert.equal(data.mode, 'for-paths')
      assert.equal(data.untaggedActiveNotes, 1)
      assert.deepEqual(data.matchedNotes.map(n => n.lifecycle), ['implemented', 'proposed', 'rejected'])
      assert.deepEqual(data.matchedNotes.map(n => n.authority), ['active-constraint', 'unshipped-proposal', 'rejected-option'])
      const impl = data.matchedNotes.find(n => n.lifecycle === 'implemented')
      assert.equal(impl.pendingSupersessionBy, `${NOTES}/proposed/feature/2026-02-01-split-worker-pool.md`)
      assert.deepEqual(impl.matchedTouches, ['src/**/*.{ts,tsx}'])
      assert.ok(impl.bytes > 0 && impl.coreWords > 0 && impl.coreStartLine > 0 && impl.coreEndLine >= impl.coreStartLine)
      assert.ok(data.totalWords > 0 && data.totalBytes > 0 && data.coreWords > 0)

      const tsxQuery = run('verify-agent-notes.mjs', ['--for-paths', 'src/ui/button.tsx', '--json'], dir)
      assert.equal(tsxQuery.code, 0, tsxQuery.err)
      assert.deepEqual(JSON.parse(tsxQuery.out).matchedNotes.map(n => n.path), [`${NOTES}/implemented/architecture/2026-01-05-one-config-loader.md`])

      const textRes = run('verify-agent-notes.mjs', ['--for-paths', 'src/config/loader.ts'], dir)
      assert.equal(textRes.code, 0, textRes.err)
      assert.match(textRes.out, /L2 candidates/u)
      assert.match(textRes.out, /PROPOSAL — not yet active/u)
      assert.match(textRes.out, /REJECTED — do not re-propose/u)
      assert.match(textRes.out, /pendingSupersessionBy/u)
      assert.match(textRes.out, /1 active note\(s\) lack Touches:/u)

      git(dir, 'init', '-q')
      write(dir, 'src/config/loader.ts', 'export const v = 1\n')
      commitAll(dir, 'seed')
      write(dir, 'src/config/loader.ts', 'export const v = 2\n')
      const forBase = run('verify-agent-notes.mjs', ['--for-base', 'HEAD', '--json'], dir)
      assert.equal(forBase.code, 0, forBase.err)
      assert.equal(JSON.parse(forBase.out).matchedNotes.length, 3)
    })

    it('negative control: rejects unarchived superseded targets, missing targets, cycles, malformed metadata, duplicate headers, and invalid CLI combinations', (t) => {
      const dir = sandbox(t)
      write(dir, `${NOTES}/README.md`, '# Agent Notes\n')
      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, implemented('Old decision'))
      write(dir, `${NOTES}/implemented/architecture/2026-01-06-new.md`, withMeta(implemented('New decision'), ['Supersedes: 2026-01-05-old.md']))
      const unarchived = run('verify-agent-notes.mjs', [], dir)
      assert.equal(unarchived.code, 1)
      assert.match(unarchived.err, /still in implemented\/.*move 2026-01-05-old\.md to archived\//u)

      write(dir, `${NOTES}/implemented/architecture/2026-01-06-new.md`, withMeta(implemented('New decision'), ['Supersedes: 2026-01-09-missing.md']))
      const missing = run('verify-agent-notes.mjs', [], dir)
      assert.equal(missing.code, 1)
      assert.match(missing.err, /Supersedes target "2026-01-09-missing\.md" not found/u)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Old decision'), ['Supersedes: 2026-01-06-new.md']))
      write(dir, `${NOTES}/implemented/architecture/2026-01-06-new.md`, withMeta(implemented('New decision'), ['Supersedes: 2026-01-05-old.md']))
      const cycle = run('verify-agent-notes.mjs', [], dir)
      assert.equal(cycle.code, 1)
      assert.match(cycle.err, /Supersedes cycle detected/u)

      unlinkSync(join(dir, `${NOTES}/implemented/architecture/2026-01-06-new.md`))
      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Bad glob'), ['Touches: src/{unclosed']))
      assert.equal(run('verify-agent-notes.mjs', [], dir).code, 1)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Escape'), ['Touches: ../escape.ts']))
      assert.equal(run('verify-agent-notes.mjs', [], dir).code, 1)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Dup'), ['Touches: src/**', 'Touches: lib/**']))
      assert.match(run('verify-agent-notes.mjs', [], dir).err, /duplicate "Touches:" header/u)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Unknown'), ['Owner: alice']))
      assert.match(run('verify-agent-notes.mjs', [], dir).err, /unrecognized header metadata "Owner:"/u)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, withMeta(implemented('Self'), ['Supersedes: 2026-01-05-old.md']))
      assert.match(run('verify-agent-notes.mjs', [], dir).err, /cannot supersede itself/u)

      write(dir, `${NOTES}/implemented/architecture/2026-01-05-old.md`, implemented('Valid'))
      assert.equal(run('verify-agent-notes.mjs', ['--for-paths', 'a.ts', '--for-base', 'HEAD'], dir).code, 2)
      assert.equal(run('verify-agent-notes.mjs', ['--for-paths'], dir).code, 2)
      assert.equal(run('verify-agent-notes.mjs', ['--for-paths', 'a.ts', '--base', 'HEAD'], dir).code, 2)
      assert.equal(run('verify-agent-notes.mjs', ['--json'], dir).code, 2)
    })

    it('computes coreWords from the exact returned coreStartLine..coreEndLine span including intermediate sections', (t) => {
      const dir = sandbox(t)
      write(dir, `${NOTES}/README.md`, '# Agent Notes\n')
      const implText = [
        '# Agent Note: Verification span cost',
        '',
        'Status: implemented',
        'Touches: src/span.ts',
        '',
        '## Problem',
        '',
        'Mismatch.',
        '',
        '## Decision',
        '',
        'Keep one span.',
        '',
        '## Verification',
        '',
        Array.from({ length: 500 }, () => 'proof').join(' '),
        '',
        '## Alternatives considered',
        '',
        '- **None.** Keep.',
        '',
        '## Consequences',
        '',
        'Consistent.',
        '',
      ].join('\n')
      const implPath = `${NOTES}/implemented/architecture/2026-01-10-span.md`
      const propPath = `${NOTES}/proposed/feature/2026-01-11-prop.md`
      const rejPath = `${NOTES}/rejected/process/2026-01-12-rej.md`
      write(dir, implPath, implText)
      write(dir, propPath, withMeta(proposed, ['Touches: src/span.ts']))
      write(dir, rejPath, withMeta(rejectedNote, ['Touches: src/span.ts']))

      const res = run('verify-agent-notes.mjs', ['--for-paths', 'src/span.ts', '--json'], dir)
      assert.equal(res.code, 0, res.err)
      const data = JSON.parse(res.out)
      const textRes = run('verify-agent-notes.mjs', ['--for-paths', 'src/span.ts'], dir)
      assert.equal(textRes.code, 0, textRes.err)
      assert.match(textRes.out, /#decision or #proposal \+ #alternatives-considered/u)

      const countSpan = (relPath, start, end) => read(dir, relPath)
        .split(/\r?\n/u)
        .slice(start - 1, end)
        .join('\n')
        .split(/\s+/u)
        .filter(Boolean)
        .length

      for (const note of data.matchedNotes) {
        const expected = countSpan(note.path, note.coreStartLine, note.coreEndLine)
        assert.equal(note.coreWords, expected, `${note.path} coreWords mismatch`)
        assert.match(textRes.out, new RegExp(`core L${note.coreStartLine}-L${note.coreEndLine} ${expected}w`, 'u'))
      }
      const impl = data.matchedNotes.find(n => n.lifecycle === 'implemented')
      assert.ok(impl.coreWords > 500, `expected implemented span with 500-word Verification > 500, got ${impl.coreWords}`)
      assert.equal(data.coreWords, data.matchedNotes.reduce((sum, n) => sum + n.coreWords, 0))
    })
  })
})
