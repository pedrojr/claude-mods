import { describe, expect, test } from 'claude-code/testing'

import { applyHunk, diffOf, discard, letterOf, pathsOf, stage, unstage } from '../hooks/changes'
import { baseName, countLines, dirName, hunkPatch, hunksText, parseDiff, parseStatus } from '../hooks/git'
import type { Git } from '../hooks/git'

const STATUS = [
  '# branch.oid 0123',
  '# branch.head main',
  '# branch.upstream origin/main',
  '# branch.ab +2 -1',
  '1 M. N... 100644 100644 100644 aaa bbb hooks/register.tsx',
  '1 .M N... 100644 100644 100644 aaa bbb README.md',
  '2 R. N... 100644 100644 100644 aaa bbb R100 docs/new name.md',
  'docs/old.md',
  'u UU N... 100644 100644 100644 100644 a b c src/app.ts',
  '? notes/todo.txt',
  '',
].join('\0')

const DIFF = [
  'diff --git a/a.ts b/a.ts',
  'index 1..2 100644',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two\r',
  '+TWO\r',
  ' three',
  '@@ -10,2 +10,3 @@',
  ' ten',
  '+ten and a half',
  ' eleven',
  '',
].join('\n')

describe('status', () => {
  test('reads branch, sync and every kind of row', () => {
    const s = parseStatus(STATUS)
    expect(s.branch).toBe('main')
    expect(s.upstream).toBe('origin/main')
    expect([s.ahead, s.behind]).toEqual([2, 1])
    expect(s.files.map(f => [f.path, f.index, f.work, f.conflict])).toEqual([
      ['hooks/register.tsx', 'M', '.', false],
      ['README.md', '.', 'M', false],
      ['docs/new name.md', 'R', '.', false],
      ['src/app.ts', 'U', 'U', true],
      ['notes/todo.txt', '.', '?', false],
    ])
    expect(s.files[2]?.orig).toBe('docs/old.md')
  })

  test('letters follow VS Code', () => {
    const [staged, , , conflict, untracked] = parseStatus(STATUS).files
    expect(letterOf(staged!, 's')).toBe('M')
    expect(letterOf(untracked!, 'w')).toBe('U')
    expect(letterOf(conflict!, 'w')).toBe('!')
  })
})

test('a nested repository, printed with a slash at the end, keeps its name', () => {
  expect([baseName('libs/vendor/'), dirName('libs/vendor/')]).toEqual(['vendor', 'libs'])
  expect([baseName('a.ts'), dirName('a.ts')]).toEqual(['a.ts', ''])
})

describe('diff', () => {
  test('splits head and hunks, counts lines and draws without carriage returns', () => {
    const d = parseDiff(DIFF)
    expect(d.head).toHaveLength(4)
    expect(d.hunks).toHaveLength(2)
    expect(countLines(d.hunks)).toEqual({ added: 2, removed: 1 })
    expect(hunksText(d.hunks).text).not.toContain('\r')
  })

  test('a hunk patch keeps the head, that hunk alone and the carriage returns', () => {
    const patch = hunkPatch(parseDiff(DIFF), 0)
    expect(patch).toContain('+++ b/a.ts')
    expect(patch).toContain('+TWO\r')
    expect(patch).not.toContain('ten and a half')
  })

  test('staging a hunk sends its patch to git apply --cached', async () => {
    const calls: { args: readonly string[]; stdin?: string }[] = []
    const git: Git = async (args, init) => {
      calls.push({ args, stdin: init?.stdin })
      return { ok: true, code: 0, out: '', err: '' }
    }
    await applyHunk(git, DIFF, 1, 'stage')
    await applyHunk(git, DIFF, 0, 'discard')
    expect(calls[0]?.args).toEqual(['apply', '--whitespace=nowarn', '--recount', '--cached', '-'])
    expect(calls[0]?.stdin).toContain('ten and a half')
    expect(calls[1]?.args).toEqual(['apply', '--whitespace=nowarn', '--recount', '-R', '-'])
  })
})

const OK = { ok: true, code: 0, out: '', err: '' }

describe('files', () => {
  const renamed = { path: 'new.ts', orig: 'old.ts', index: 'R', work: '.', conflict: false }

  test('a rename goes in and out of the index with its old path', async () => {
    const calls: (readonly string[])[] = []
    const git: Git = async args => (calls.push(args), OK)
    await unstage(git, pathsOf([renamed]))
    await diffOf(git, renamed, 's')
    expect(calls[1]).toEqual(['restore', '--staged', '--', 'new.ts', 'old.ts'])
    expect(calls[2]?.slice(-3)).toEqual(['--', 'new.ts', 'old.ts'])
  })

  test('a hunk of a renamed file leaves the rename alone', () => {
    const raw = ['diff --git a/old.ts b/new.ts', 'similarity index 90%', 'rename from old.ts', 'rename to new.ts', '--- a/old.ts', '+++ b/new.ts', '@@ -1 +1 @@', '-a', '+b', ''].join('\n')
    expect(hunkPatch(parseDiff(raw), 0)).toBe('diff --git a/new.ts b/new.ts\n--- a/new.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b\n')
  })

  test('a failed unstage never falls back to deleting from the index', async () => {
    const calls: (readonly string[])[] = []
    const git: Git = async args => (calls.push(args), args[0] === 'restore' ? { ...OK, ok: false, code: 128 } : OK)
    expect((await unstage(git, ['a.ts'])).ok).toBe(false)
    expect(calls.some(a => a[0] === 'rm')).toBe(false)
  })

  test('a long list of paths is split over several calls', async () => {
    const seen: string[] = []
    let calls = 0
    const git: Git = async args => {
      calls++
      seen.push(...args.slice(args.indexOf('--') + 1))
      return OK
    }
    const paths = Array.from({ length: 1000 }, (_, i) => `src/some/folder/with/a/long/name/file-${i}.ts`)
    await stage(git, paths)
    expect(calls).toBeGreaterThan(1)
    expect(seen).toEqual(paths)
    calls = 0
    await discard(git, [])
    expect(calls).toBe(0)
  })
})

const PANE = {
  plugin: 'git-changes',
  component: 'Pane',
  requestId: 'git-changes',
  props: { title: 'Changes', isFocused: false, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const ok = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the pane lists staged and unstaged files, opens a diff and stages a file', async ($, on) => {
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'changes' } }))
  on('session.cwd', () => ({ value: 'D:/repo' }))
  on('env.get', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const argv = e.argv.filter(a => !/^(core|color|diff|log)\./.test(a) && a !== '-c' && a !== '--literal-pathspecs')
    ran.push(argv)
    if (argv[1] === 'rev-parse') return ok('D:/repo\n')
    if (argv.includes('status')) return ok(STATUS)
    if (argv[1] === 'diff') return ok(DIFF)
    return ok('')
  })

  await $.session.start({ cwd: 'D:/repo', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'changes', args: '' } as Parameters<typeof $.command.run>[0])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /main/ }))?.text).toBe('⎇ main ↑2 ↓1')
  expect(await ui.find({ type: 'Text', text: /register\.tsx/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /todo\.txt/ })).toBeTruthy()

  await ui.press({ key: 'open:w:README.md' })
  expect(await ui.find({ type: 'Code' })).toBeTruthy()

  await ui.press({ key: 'stage:w:README.md' })
  expect(ran.some(a => a[1] === 'add' && a.includes('README.md'))).toBe(true)
  await ui.unmount()
})
