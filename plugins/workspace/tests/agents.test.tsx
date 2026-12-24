import { expect, test } from 'claude-code/testing'

import { shownSessions } from '../hooks/agents'
import type { AgentView, SessionView } from '../types'

const NOW = 10_000_000

const REGISTRY = JSON.stringify({
  pid: 7,
  sessionId: 'other',
  hostSessionId: 'local_abc-123',
  cwd: 'D:\\work',
  name: 'Refactor billing',
  status: 'busy',
  entrypoint: 'claude-desktop',
})
const TRANSCRIPT = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'D:\\work\\billing.ts' } }] },
})

const PANE = {
  plugin: 'workspace',
  component: 'Pane',
  requestId: 'workspace',
  props: {
    title: 'Agents',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'workspace',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 6, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} },
} as const

const session = (over: Partial<SessionView>): SessionView => ({
  sessionId: 's',
  hostSessionId: null,
  name: 'n',
  cwd: '/',
  entrypoint: 'CLI',
  isSelf: false,
  active: false,
  lastAt: 0,
  lastLine: null,
  agents: [],
  ...over,
})

const agent = (id: string, active: boolean): AgentView => ({ id, label: id, type: 'Explore', active, lastAt: 0, lastLine: null, parentId: null, status: active ? 'running' : 'done', model: null, prompt: null, result: null, tools: 0, recent: [], messages: [], startedAt: 0, endedAt: 0 })

test('every warm session stays listed in its order; idle agents hide behind a count', () => {
  const all = [
    session({ sessionId: 'self', isSelf: true, agents: [agent('a1', true), agent('a2', false)] }),
    session({ sessionId: 'busy', active: true }),
    session({ sessionId: 'idle', agents: [agent('a3', false)] }),
  ]
  const compact = shownSessions(all, false)
  expect(compact.sessions.map(s => s.sessionId)).toEqual(['self', 'busy', 'idle'])
  expect(compact.sessions[0]?.agents.map(a => a.id)).toEqual(['a1'])
  expect(compact.sessions[2]?.agents).toEqual([])
  // The idle agents a2 and a3.
  expect(compact.hidden).toBe(2)
  const full = shownSessions(all, true)
  expect(full.sessions.length).toBe(3)
  expect(full.hidden).toBe(0)
})

test('another active session shows, and its title opens it in the desktop app', async ($, on) => {
  const opened: string[][] = []
  let panes = 0
  on('command.register', () => ({ value: { command: 'workspace' } }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.cwd', () => ({ value: 'D:/work' }))
  on('agent.list', () => ({ value: [] }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.id', () => ({ value: 'self' }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : e.name === 'OS' ? 'Windows_NT' : undefined }))
  on('fs.list', (_, e) => ({
    value: /[\\/]sessions$/.test(e.path) ? [{ name: '7.json', kind: 'file', size: 1, mtimeMs: 1, isLink: false }] : [],
  }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 10, mtimeMs: NOW - 1000, isLink: false } }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('.jsonl') ? TRANSCRIPT : REGISTRY }))
  on('process.run', (_, e) => {
    // git is not what this test looks at: no repository here.
    if (e.argv[0] === 'git') {
      return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    // The OS language probe at session start is not an open.
    if (e.argv[0] === 'powershell') {
      return { value: { exitCode: 0, stdout: 'en-US\r\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.open', () => {
    panes += 1
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Only the list: no Changes or Diff sections any more.
  expect(await ui.find({ type: 'Text', text: 'CHANGES' })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: 'DIFF' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /Refactor billing/ }))?.text).toBe('Refactor billing')
  expect((await ui.find({ type: 'Text', text: /billing\.ts/ }))?.text).toBe('↳ Edit: billing.ts')
  await ui.press({ key: 'open:session:other' })
  expect(opened).toEqual([
    ['rundll32', 'url.dll,FileProtocolHandler', 'claude://code/continue?session=local_abc-123&source=desktop_action'],
  ])

  await ui.unmount()

  // The terminal opened nothing by itself; the band's button does.
  expect(panes).toBe(0)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /active/ }))?.text).toContain('1 other session active')
  await band.press({ key: 'open-workspace' })
  expect(panes).toBe(1)
  await band.unmount()
})

test('a transcript over 4 MiB is read from its end, and an agent cut off long ago is not running', async ($, on) => {
  const size = 9 * 1024 * 1024
  const reads: unknown[] = []
  on('command.register', () => ({ value: { command: 'workspace' } }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.cwd', () => ({ value: '/work' }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'self' }))
  on('agent.list', () => ({ value: [] }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.list', (_, e) => {
    if (/[\\/]sessions$/.test(e.path)) return { value: [{ name: '7.json', kind: 'file', size: 1, mtimeMs: 1, isLink: false }] }
    const file = (name: string, mtimeMs: number) => ({ name, kind: 'file' as const, size: 10, mtimeMs, isLink: false })
    return {
      value: [
        file('agent-old.jsonl', NOW - 2 * 60 * 60 * 1000),
        file('agent-old.meta.json', 1),
        file('agent-new.jsonl', NOW - 1000),
        file('agent-new.meta.json', 1),
      ],
    }
  })
  on('fs.stat', () => ({ value: { kind: 'file', size, mtimeMs: NOW - 1000, isLink: false } }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('.meta.json')) return { value: JSON.stringify({ agentType: 'Explore', description: e.path.includes('agent-old') ? 'cut off' : 'at work' }) }
    if (!e.path.endsWith('.jsonl')) return { value: REGISTRY }
    if (e.path.includes('agent-')) return { value: TRANSCRIPT }
    reads.push([e.offset, e.length])
    return { value: `"cut line"}\n${TRANSCRIPT}` }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /↳ Edit: billing\.ts/ })).toBeTruthy()
  expect(reads).toEqual([[size - 256 * 1024, 256 * 1024]])
  expect(await ui.find({ type: 'Text', text: /at work/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /cut off/ })).toBeFalsy()
  await ui.unmount()
})

test('on a Portuguese system the pane is titled Sessões', async ($, on) => {
  const titles: string[] = []
  on('command.register', () => ({ value: { command: 'workspace' } }))
  on('env.get', (_, e) => ({ value: e.name === 'OS' ? 'Windows_NT' : undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'pt-BR\r\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.id', () => ({ value: 'self' }))
  on('agent.list', () => ({ value: [] }))
  on('clock.now', () => ({ value: 0 }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.list', () => ({ value: [] }))
  on('ui.open', (_, e) => {
    titles.push(String((e as { title?: string }).title))
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'workspace', args: '' } as Parameters<typeof $.command.run>[0])
  expect(titles).toEqual(['Sessões'])
})
