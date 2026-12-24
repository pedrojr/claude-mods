import { describe, expect, test } from 'claude-code/testing'

import { conflictsOf, parseConflicts, resolveAll, resolveBlock } from '../hooks/merge'

const FILE = [
  'import a',
  '<<<<<<< HEAD',
  'const x = 1',
  '=======',
  'const x = 2',
  'const y = 3',
  '>>>>>>> feature/login',
  'middle',
  '<<<<<<< HEAD',
  'ours two',
  '||||||| base',
  'base two',
  '=======',
  'theirs two',
  '>>>>>>> feature/login',
  'end',
  '',
].join('\r\n')

describe('markers', () => {
  test('reads blocks, labels, base and the line ending', () => {
    const p = parseConflicts(FILE)
    const blocks = conflictsOf(p)
    expect(p.eol).toBe('\r\n')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ ours: ['const x = 1'], theirs: ['const x = 2', 'const y = 3'], oursLabel: 'HEAD', theirsLabel: 'feature/login', line: 2, base: null })
    expect(blocks[1]?.base).toEqual(['base two'])
  })

  test('lines outside the block keep their own line endings, and other blocks their markers', () => {
    const mixed = 'lf\ncrlf\r\n<<<<<<< HEAD\r\na\r\n=======\r\nb\r\n>>>>>>> x\r\nend\n'
    expect(resolveBlock(mixed, 0, 'theirs')).toBe('lf\ncrlf\r\nb\r\nend\n')
    expect(resolveBlock(FILE, 0, 'ours')).toContain('||||||| base')
  })

  test('a block at the end of a file with no last line break leaves none', () => {
    expect(resolveAll('a\r\n<<<<<<< HEAD\r\nb\r\n=======\r\nc\r\n>>>>>>> x', 'ours')).toBe('a\r\nb')
  })

  test('a choice replaces one block and keeps the other, with CRLF', () => {
    const out = resolveBlock(FILE, 0, 'both')
    expect(out.startsWith('import a\r\nconst x = 1\r\nconst x = 2\r\nconst y = 3\r\nmiddle\r\n<<<<<<< HEAD')).toBe(true)
    expect(conflictsOf(parseConflicts(out))).toHaveLength(1)
    expect(resolveBlock(FILE, 1, { text: 'mine\nand theirs' })).toContain('mine\r\nand theirs\r\nend')
    expect(resolveBlock(FILE, 1, 'base')).toContain('middle\r\nbase two\r\nend')
  })

  test('taking every incoming side leaves no markers', () => {
    const out = resolveAll(FILE, 'theirs')
    expect(out).toBe(['import a', 'const x = 2', 'const y = 3', 'middle', 'theirs two', 'end', ''].join('\r\n'))
  })

  test('an unclosed marker is plain text', () => {
    expect(conflictsOf(parseConflicts('a\n<<<<<<< HEAD\nb\n'))).toHaveLength(0)
  })
})

const PANE = {
  plugin: 'git-conflicts',
  component: 'Pane',
  requestId: 'git-conflicts',
  props: { title: 'Conflicts', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const ok = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

test('the pane shows a merge in progress and writes the incoming side of a block', async ($, on) => {
  let disk = FILE
  on('command.register', () => ({ value: { command: 'conflicts' } }))
  on('session.cwd', () => ({ value: 'D:/repo' }))
  on('env.get', () => ({ value: undefined }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.read', () => ({ value: disk }))
  on('fs.write', (_, e) => {
    disk = e.text
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const argv = e.argv.filter(a => !/^(core|color|diff|log)\./.test(a) && a !== '-c' && a !== '--literal-pathspecs')
    if (argv[1] === 'rev-parse' && argv[2] === '--show-toplevel') return ok('D:/repo\n')
    if (argv[1] === 'rev-parse' && argv.includes('MERGE_HEAD')) return ok('abc\n')
    if (argv[1] === 'rev-parse') return ok('', 1)
    if (argv.includes('status')) return ok(['# branch.head main', 'u UU N... 100644 100644 100644 100644 a b c src/app.ts', ''].join('\0'))
    return ok('')
  })

  await $.session.start({ cwd: 'D:/repo', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'conflicts', args: '' } as Parameters<typeof $.command.run>[0])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Merge/ }))?.text).toContain('1 file in conflict')
  expect((await ui.find({ type: 'Text', text: /Conflict 1 of 2/ }))?.text).toBe('Conflict 1 of 2 · line 2')
  await ui.press({ key: 'theirs:src/app.ts#0' })
  expect(disk.startsWith('import a\r\nconst x = 2\r\nconst y = 3\r\nmiddle')).toBe(true)
  await ui.unmount()
})
