import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-12T12:00:00Z')

const SESSION = '0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45.jsonl'

const signal = () => {
  let fire = (): void => {}
  const fired = new Promise<void>(resolve => {
    fire = resolve
  })
  return { fire, fired }
}

/** A machine with one Claude Code session, twenty days old: over the default age of 15 days, under 30. */
function machine(on: On) {
  const m = {
    removed: [] as string[],
    walking: signal(),
    reopened: signal(),
    /** The first look at the session waits for this. */
    released: Promise.resolve(),
    onAsk: async (): Promise<void> => {},
  }
  on('command.register', () => ({ value: { command: 'clean' } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:/Users/me' : undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'en-US', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  let opens = 0
  on('ui.open', () => {
    opens += 1
    if (opens === 2) m.reopened.fire()
    return { value: { isPlaced: false, reason: 'no pane here' } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // $.ui.ask is a call of the AskUserQuestion tool: the person picks Delete.
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    await m.onAsk()
    return { result: { questions: e.questions, answers: { [e.questions[0]!.question]: 'Delete' } } }
  })
  on('fs.stat', (_, e) =>
    e.path.endsWith('.jsonl')
      ? { value: { kind: 'file', size: 4096, mtimeMs: NOW - 20 * DAY, isLink: false } }
      : { value: { kind: 'dir', size: 0, mtimeMs: NOW - 90 * DAY, isLink: false } },
  )
  on('fs.remove', (_, e) => {
    m.removed.push(e.path)
    return { value: undefined }
  })
  on('fs.list', async (_, e) => {
    const path = e.path.replace(/\\/g, '/')
    if (path.endsWith('/.claude/projects')) return { value: [{ name: 'p', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    if (!path.endsWith('/.claude/projects/p')) return { value: [] }
    m.walking.fire()
    await m.released
    return { value: [{ name: SESSION, kind: 'file', size: 4096, mtimeMs: NOW - 20 * DAY, isLink: false }] }
  })
  return m
}

test('an age changed during a scan starts it over, so a younger session is not listed for deletion', async ($, on) => {
  const m = machine(on)
  const released = signal()
  m.released = released.fired
  const clean = (args: string) => $.command.run({ command: 'clean', args } as Parameters<typeof $.command.run>[0])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // No pane is placed, so each command answers with the list once the scan ends.
  const first = clean('')
  await m.walking.fired
  const second = clean('30')
  await m.reopened.fired
  // The second command joins the scan under way a few steps after it asks for the pane: give it time.
  for (let i = 0; i < 10; i += 1) await clean('help')
  released.fire()
  expect((await first).text).toBe('Nothing to clean.')
  expect((await second).text).toBe('Nothing to clean.')
  expect(m.removed).toEqual([])
})

test('a scan run while the question is open cancels the clean', async ($, on) => {
  const m = machine(on)
  const clean = (args: string) => $.command.run({ command: 'clean', args } as Parameters<typeof $.command.run>[0])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await clean('')).text).toContain('Found: 4.0 KB')
  // The yes was about the list before.
  m.onAsk = async () => void (await clean(''))
  expect((await clean('run')).text).toBe('The scan is out of date. Scan again.')
  expect(m.removed).toEqual([])
  m.onAsk = async () => {}
  expect((await clean('run')).text).toContain('Freed: 4.0 KB')
  expect(m.removed.length).toBe(1)
})
