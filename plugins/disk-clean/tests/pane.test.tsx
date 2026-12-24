import { expect, test } from 'claude-code/testing'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-12T12:00:00Z')

const PANE = {
  plugin: 'disk-clean',
  component: 'Pane',
  requestId: 'disk-clean',
  surface: 'desktop',
  props: { title: 'Disk cleanup', isFocused: false, bodyColumns: 56, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const SESSION = '0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45.jsonl'

test('an age changed during a scan starts it over, so a younger session is not listed for deletion', async ($, on) => {
  let release = (): void => {}
  const held = new Promise<void>(resolve => {
    release = resolve
  })
  let hasHeld = false
  const removed: string[] = []
  on('command.register', () => ({ value: { command: 'clean' } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:/Users/me' : undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'en-US', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'dir', size: 0, mtimeMs: NOW - 90 * DAY, isLink: false } }))
  on('fs.remove', (_, e) => {
    removed.push(e.path)
    return { value: undefined }
  })
  on('fs.list', async (_, e) => {
    const path = e.path.replace(/\\/g, '/')
    if (path.endsWith('/.claude/projects')) return { value: [{ name: 'p', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    if (!path.endsWith('/.claude/projects/p')) return { value: [] }
    if (!hasHeld) {
      hasHeld = true
      await held
    }
    // Twenty days old: over the default of 15, under the 30 asked for.
    return { value: [{ name: SESSION, kind: 'file', size: 4096, mtimeMs: NOW - 20 * DAY, isLink: false }] }
  })

  const clean = (args: string) => $.command.run({ command: 'clean', args } as Parameters<typeof $.command.run>[0])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clean('')
  await clean('30')
  release()
  const ui = await $.ui.mount(PANE)
  for (let i = 0; i < 100 && !(await ui.find({ type: 'Text', text: /Nothing to clean/ })); i += 1) await new Promise(r => setTimeout(r, 5))
  expect(await ui.find({ type: 'Text', text: /30 days/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Nothing to clean/ })).toBeTruthy()

  // Back at 15 days the same session is found.
  await clean('15')
  for (let i = 0; i < 100 && !(await ui.find({ type: 'Text', text: /4\.0 KB in 1 item/ })); i += 1) await new Promise(r => setTimeout(r, 5))
  expect(await ui.find({ type: 'Text', text: /4\.0 KB in 1 item/ })).toBeTruthy()
  expect(removed).toEqual([])
  await ui.unmount()
})
