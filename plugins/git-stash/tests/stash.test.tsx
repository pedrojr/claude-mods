import { describe, expect, test } from 'claude-code/testing'

import type { Git } from '../hooks/git'
import { apply, hasConflicts, parseStashList, parseSubject, push, refOf } from '../hooks/stash'

const US = '\x1f'
const LIST = [
  ['stash@{0}', 'aaa111', 'On main: meu rótulo', '1797854857', '2 minutes ago'].join(US),
  ['stash@{1}', 'bbb222', 'WIP on feat/x: 1a2b3c4 fix the parser', '1797850000', '3 hours ago'].join(US),
  '',
].join('\n')

describe('list', () => {
  test('reads labels, branches and WIP subjects', () => {
    expect(parseSubject('On main: hello: world')).toEqual({ branch: 'main', label: 'hello: world', isWip: false })
    const rows = parseStashList(LIST)
    expect(rows.map(r => [r.ref, r.hash, r.branch, r.label, r.isWip])).toEqual([
      ['stash@{0}', 'aaa111', 'main', 'meu rótulo', false],
      ['stash@{1}', 'bbb222', 'feat/x', 'fix the parser', true],
    ])
    expect(rows[0]?.time).toBe(1797854857000)
  })
})

describe('push', () => {
  test('names the picked paths, the label and the untracked flag', async () => {
    const calls: (readonly string[])[] = []
    const git: Git = async args => {
      calls.push(args)
      return { ok: true, code: 0, out: '', err: '' }
    }
    await push(git, { message: ' wip login ', paths: ['a.ts', 'new.txt'], includeUntracked: true, keepIndex: false })
    await push(git, { message: '', paths: [], includeUntracked: false, keepIndex: true })
    expect(calls).toEqual([
      ['stash', 'push', '--include-untracked', '-m', 'wip login', '--pathspec-from-file=-', '--pathspec-file-nul'],
      ['stash', 'push', '--keep-index'],
    ])
  })
})

describe('apply and drop', () => {
  const bad = (err: string, out = '') => ({ ok: false, code: 1, out, err })

  test('goes on without --index when git asks for it, and stops on real conflicts', async () => {
    const calls: (readonly string[])[] = []
    const refuse: Git = async args => (calls.push(args), args.includes('--index') ? bad('error: conflicts in index. Try without --index.') : { ok: true, code: 0, out: '', err: '' })
    expect((await apply(refuse, 'stash@{0}', false)).ok).toBe(true)
    expect(calls).toHaveLength(2)
    const clash: Git = async () => bad('', 'Auto-merging a.ts\nCONFLICT (content): Merge conflict in a.ts\n')
    expect(hasConflicts(await apply(clash, 'stash@{0}', true))).toBe(true)
  })

  test('a file named after conflicts is not a conflict', () => {
    expect(hasConflicts({ ok: true, code: 0, out: 'modified: src/conflicts.ts', err: '' })).toBe(false)
  })

  test('finds a stash by its commit after the list moved', async () => {
    const git: Git = async () => ({ ok: true, code: 0, out: LIST, err: '' })
    expect(await refOf(git, 'bbb222')).toBe('stash@{1}')
    expect(await refOf(git, 'ccc333')).toBeNull()
  })
})

test('a picked rename leaves the index first, then goes whole', async () => {
  const calls: { args: readonly string[]; stdin?: string }[] = []
  const git: Git = async (args, init) => (calls.push({ args, stdin: init?.stdin }), { ok: true, code: 0, out: '', err: '' })
  await push(git, { message: '', paths: ['new.ts', 'old.ts'], renamed: ['new.ts', 'old.ts'], includeUntracked: false, keepIndex: false })
  expect(calls[0]?.args).toEqual(['restore', '--staged', '--', 'new.ts', 'old.ts'])
  expect(calls[1]?.args).toContain('--include-untracked')
  expect(calls[1]?.stdin).toBe('new.ts\0old.ts')
})

const PANE = {
  plugin: 'git-stash',
  component: 'Pane',
  requestId: 'git-stash',
  props: { title: 'Stash', isFocused: false, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const STATUS = ['# branch.head main', '1 .M N... 100644 100644 100644 a b src/a.ts', '? notes.txt', ''].join('\0')
const ok = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the pane stashes the picked file with its label, and drops a stash after asking', async ($, on) => {
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'stash' } }))
  on('session.cwd', () => ({ value: 'D:/repo' }))
  on('env.get', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  // $.ui.ask is a call of the AskUserQuestion tool: the person picks Drop.
  on('tool.call', (_, e) => {
    const q = (e as unknown as { questions: { question: string }[] }).questions[0]!.question
    return { result: { questions: [], answers: { [q]: 'Drop' } } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const argv = e.argv.filter(a => !/^(core|color|diff|log)\./.test(a) && a !== '-c' && a !== '--literal-pathspecs')
    ran.push(argv)
    if (argv[1] === 'rev-parse') return ok('D:/repo\n')
    if (argv.includes('status')) return ok(STATUS)
    if (argv[1] === 'stash' && argv[2] === 'list') return ok(LIST)
    return ok('')
  })

  await $.session.start({ cwd: 'D:/repo', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'stash', args: '' } as Parameters<typeof $.command.run>[0])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /meu rótulo/ })).toBeTruthy()
  // Unpick notes.txt, leaving src/a.ts, then type a label and stash.
  await ui.press({ key: 'pick:notes.txt' })
  await ui.input({ key: 'label', text: 'login wip' })
  const pushed = ran.find(a => a[1] === 'stash' && a[2] === 'push')
  expect(pushed).toEqual(['git', 'stash', 'push', '-m', 'login wip', '--pathspec-from-file=-', '--pathspec-file-nul'])

  await ui.press({ key: 'drop:aaa111' })
  expect(ran.some(a => a[2] === 'drop' && a[3] === 'stash@{0}')).toBe(true)
  await ui.unmount()
})
