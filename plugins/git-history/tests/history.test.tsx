import { describe, expect, test } from 'claude-code/testing'

import type { Git } from '../hooks/git'
import { ageText, parseBlame, parseLog, parseRange, readCommit, readLineLog, repoPath } from '../hooks/history'

const RS = '\x1e'
const US = '\x1f'
const row = (graph: string, hash: string, subject: string, refs = '') => `${graph}${RS}${[hash, hash.slice(0, 7), 'Ana', '1797106112', '9 days ago', subject, refs, ''].join(US)}`

const LOG = [row('* ', 'a'.repeat(40), 'feat: one', 'HEAD -> main'), '|\\  ', row('| * ', 'b'.repeat(40), 'fix: two'), row('* ', 'c'.repeat(40), 'chore: three'), ''].join('\n')

const blameLine = (hash: string, orig: number, final: number, text: string, group?: number) =>
  [
    `${hash} ${orig} ${final}${group ? ` ${group}` : ''}`,
    'author Ana',
    'author-mail <a@x>',
    'author-time 1794158202',
    'author-tz -0300',
    'summary first commit',
    'filename a.ts',
    `\t${text}`,
  ].join('\n')

describe('log', () => {
  test('reads commits, refs and graph lines', () => {
    const commits = parseLog(LOG)
    expect(commits.map(c => [c.short, c.subject, c.refs, c.graph])).toEqual([
      ['aaaaaaa', 'feat: one', 'HEAD -> main', '*'],
      ['bbbbbbb', 'fix: two', '', '| *'],
      ['ccccccc', 'chore: three', '', '*'],
    ])
    expect(commits[0]?.graphAfter).toEqual(['|\\'])
    expect(commits[0]?.time).toBe(1797106112000)
  })
})

describe('blame', () => {
  test('groups consecutive lines of one commit and keeps line numbers', () => {
    const raw = [
      blameLine('1'.repeat(40), 1, 1, 'import a', 2),
      blameLine('1'.repeat(40), 2, 2, 'import b'),
      blameLine('2'.repeat(40), 3, 3, 'const x = 1\r', 1),
      blameLine('1'.repeat(40), 4, 4, 'end', 1),
      '',
    ].join('\n')
    const chunks = parseBlame(raw)
    expect(chunks.map(c => [c.short, c.start, c.lines])).toEqual([
      ['1111111', 1, ['import a', 'import b']],
      ['2222222', 3, ['const x = 1']],
      ['1111111', 4, ['end']],
    ])
    expect(chunks[0]).toMatchObject({ author: 'Ana', summary: 'first commit', time: 1794158202000 })
  })
})

describe('commits', () => {
  test('a rename keeps its old path, and a merge lists what it brought in', async () => {
    const calls: (readonly string[])[] = []
    const git: Git = async args => (calls.push(args), { ok: true, code: 0, out: args.includes('--name-status') ? 'M\ta.ts\nR090\told.ts\tnew.ts\n' : 'msg\n', err: '' })
    expect((await readCommit(git, 'abc')).files).toEqual([{ status: 'M', path: 'a.ts' }, { status: 'R', path: 'new.ts', orig: 'old.ts' }])
    expect(calls[1]).toContain('--first-parent')
  })

  test('a range past the end says so in git\'s words', async () => {
    const git: Git = async () => ({ ok: false, code: 128, out: '', err: 'fatal: file a.ts has only 21 lines' })
    expect(await readLineLog(git, 'a.ts', 900, 910, 40)).toEqual({ rows: [], error: 'file a.ts has only 21 lines' })
  })
})

describe('input', () => {
  test('ranges', () => {
    expect(parseRange('10-40')).toEqual({ from: 10, to: 40 })
    expect(parseRange('40,10')).toEqual({ from: 10, to: 40 })
    expect(parseRange('25')).toEqual({ from: 25, to: 25 })
    expect(parseRange('10+5')).toEqual({ from: 10, to: 14 })
    expect(parseRange('abc')).toBeNull()
    expect(parseRange('0-3')).toBeNull()
  })

  test('paths become repository-relative, case-blind on Windows drives', () => {
    expect(repoPath('D:/dev/repo', 'D:/dev/repo', 'd:\\dev\\repo\\src\\a.ts')).toBe('src/a.ts')
    expect(repoPath('D:/dev/repo', 'D:/dev/repo/src', '../README.md')).toBe('README.md')
    expect(repoPath('D:/dev/repo', 'D:/dev/repo', 'D:/other/x.ts')).toBeNull()
    expect(repoPath('/home/me/repo', '/home/me/repo', 'lib/x.ts')).toBe('lib/x.ts')
  })

  test('ages in both languages', () => {
    const now = Date.parse('2026-12-21T12:00:00Z')
    expect(ageText(now - 3 * 86_400_000, now, 'pt')).toBe('3 dias')
    expect(ageText(now - 65 * 86_400_000, now, 'en')).toBe('2 months')
  })
})

const PANE = {
  plugin: 'git-history',
  component: 'Pane',
  requestId: 'git-history',
  props: { title: 'History', isFocused: false, bodyColumns: 86, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const ok = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the pane lists the log, then blames a file Claude edited', async ($, on) => {
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'history' } }))
  on('session.cwd', () => ({ value: 'D:/repo' }))
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: Date.parse('2026-12-21T12:00:00Z') }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.read', () => ({ value: 'import a\nimport b\n' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => {
    const argv = e.argv.filter(a => !/^(core|color|diff|log)\./.test(a) && a !== '-c' && a !== '--literal-pathspecs')
    ran.push(argv)
    if (argv[1] === 'rev-parse') return ok('D:/repo\n')
    if (argv[1] === 'log') return ok(LOG)
    if (argv[1] === 'blame') return ok([blameLine('1'.repeat(40), 1, 1, 'import a', 2), blameLine('1'.repeat(40), 2, 2, 'import b'), ''].join('\n'))
    return ok('')
  })

  await $.session.start({ cwd: 'D:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Edit', file_path: 'D:\\repo\\src\\a.ts', old_string: 'x', new_string: 'y' })
  await $.command.run({ command: 'history', args: '' } as Parameters<typeof $.command.run>[0])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /feat: one/ })).toBeTruthy()
  await ui.press({ key: 'recent:src/a.ts' })
  await ui.press({ key: 'mode:blame' })
  expect(ran.some(a => a[1] === 'blame' && a.includes('src/a.ts') && a.includes('1,2'))).toBe(true)
  expect(await ui.find({ type: 'Text', text: /1111111/ })).toBeTruthy()
  await ui.unmount()
})

test('a target asked for while another is being read is the one that ends on screen', async ($, on) => {
  const signal = () => {
    let fire = (): void => {}
    const fired = new Promise<void>(resolve => {
      fire = resolve
    })
    return { fire, fired }
  }
  const [reading, released] = [signal(), signal()]
  const logs: string[][] = []
  on('command.register', () => ({ value: { command: 'history' } }))
  on('session.cwd', () => ({ value: 'D:/repo' }))
  on('env.get', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', async (_, e) => {
    if (e.argv.includes('rev-parse')) return ok('D:/repo\n')
    if (!e.argv.includes('log')) return ok('')
    logs.push([...e.argv])
    reading.fire()
    await released.fired
    return ok(LOG)
  })
  const history = (args: string) => $.command.run({ command: 'history', args } as Parameters<typeof $.command.run>[0])
  await $.session.start({ cwd: 'D:/repo', surface: 'desktop', isInteractive: true })
  const first = history('')
  await reading.fired
  const second = history('src/a.ts')
  // Each mount is a round trip through the engine: time for the second command to join the read.
  for (let i = 0; i < 5; i += 1) await (await $.ui.mount({ ...PANE, surface: 'desktop' })).unmount()
  released.fire()
  await Promise.all([first, second])
  expect(logs.length).toBe(2)
  expect(logs[0]!.includes('src/a.ts')).toBe(false)
  expect(logs[1]!.includes('src/a.ts')).toBe(true)
})
