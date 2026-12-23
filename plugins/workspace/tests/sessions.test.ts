import { describe, expect, test } from 'claude-code/testing'

import {
  activityOf,
  durationText,
  treeRows,
  agentIdOf,
  desktopLink,
  lastLineOf,
  openUrlArgv,
  ordered,
  parseAgentMeta,
  parseRegistry,
  projectSlug,
  visible,
  vscodeArgvs,
  vscodeLink,
} from '../hooks/sessions'
import type { AgentView, SessionView } from '../types'

const line = (value: unknown) => JSON.stringify(value)
const HOUR = 60 * 60 * 1000

const session = (over: Partial<SessionView>): SessionView => ({
  sessionId: 's',
  hostSessionId: null,
  name: 's',
  cwd: '',
  entrypoint: 'CLI',
  isSelf: false,
  active: false,
  lastAt: 0,
  lastLine: null,
  agents: [],
  ...over,
})

const agent = (over: Partial<AgentView>): AgentView => ({
  status: 'done', model: null, prompt: null, result: null, tools: 0, recent: [], messages: [], startedAt: 0, endedAt: 0,
  id: 'a',
  label: 'a',
  type: 'Explore',
  active: false,
  lastAt: 0,
  lastLine: null,
  parentId: null,
  ...over,
})

describe('registry and meta', () => {
  test('parses a desktop session entry', async () => {
    const row = parseRegistry(
      line({
        pid: 1,
        sessionId: 'abc',
        hostSessionId: 'local_6c0905fb-84e0',
        cwd: 'D:\\dev\\claude-mods',
        name: 'Commit and mod',
        status: 'busy',
        entrypoint: 'claude-desktop',
      }),
    )
    expect(row).toEqual({
      sessionId: 'abc',
      hostSessionId: 'local_6c0905fb-84e0',
      name: 'Commit and mod',
      cwd: 'D:\\dev\\claude-mods',
      entrypoint: 'desktop',
      busy: true,
    })
    expect(parseRegistry('not json')).toBe(null)
    expect(parseRegistry(line({ pid: 1, sessionId: 'x', hostSessionId: 'local_a&b=c' }))?.hostSessionId).toBe(null)
  })

  test('reads a subagent meta file and its id', async () => {
    expect(parseAgentMeta(line({ agentType: 'general-purpose', description: 'Review module 2', finished: true }))).toEqual({
      label: 'Review module 2',
      type: 'general-purpose',
      finished: true,
      model: null,
    })
    expect(agentIdOf('agent-a0e2a31e0a2b5b622.jsonl')).toBe('a0e2a31e0a2b5b622')
    expect(agentIdOf('agent-a0e2a31e0a2b5b622.meta.json')).toBe(null)
  })

  test('names the project folder as Claude Code does', async () => {
    expect(projectSlug('D:\\dev\\claude-mods')).toBe('D--dev-claude-mods')
  })
})

describe('last line', () => {
  test('takes the last tool call, skipping side-chain lines in a main transcript', async () => {
    const text = [
      line({ type: 'user', message: { content: 'Fix the login bug' } }),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }] } }),
      line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'x' } }] } }),
    ].join('\n')
    expect(lastLineOf(text)).toBe('Bash: Run tests')
    expect(lastLineOf(text, true)).toBe('Grep: x')
  })

  test('falls back to the reply, then the prompt', async () => {
    expect(lastLineOf(line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.\nMore' }] } }))).toBe('Done.')
    expect(lastLineOf(line({ type: 'assistant', message: { content: [{ type: 'text', text: '## Wrote **the** `file`' }] } }))).toBe('Wrote the file')
    expect(lastLineOf(line({ type: 'user', message: { content: 'Summarize the notes' } }))).toBe('Summarize the notes')
  })
})

describe('what shows', () => {
  test('keeps active or warm items, drops cold ones', async () => {
    const now = 10 * HOUR
    const shown = visible(
      [
        session({ sessionId: 'cold', lastAt: now - 2 * HOUR }),
        session({ sessionId: 'warm', lastAt: now - 10 * 60 * 1000 }),
        session({ sessionId: 'busy', active: true, lastAt: now - 3 * HOUR }),
        session({ sessionId: 'host', lastAt: now - 3 * HOUR, agents: [agent({ id: 'x', active: true, lastAt: now - 3 * HOUR })] }),
        session({ sessionId: 'mixed', lastAt: now, agents: [agent({ id: 'old', lastAt: now - 2 * HOUR }), agent({ id: 'new', lastAt: now - 1000 })] }),
      ],
      now,
      HOUR,
    )
    expect(shown.map(s => s.sessionId)).toEqual(['busy', 'host', 'mixed', 'warm'])
    expect(shown.find(s => s.sessionId === 'mixed')?.agents.map(a => a.id)).toEqual(['new'])
  })

  test('lists warm sessions most recent first, a running one or an agent counting as now', async () => {
    const now = 10 * HOUR
    const shown = visible(
      [
        session({ sessionId: 'older', lastAt: now - 40 * 60 * 1000 }),
        session({ sessionId: 'newer', lastAt: now - 5 * 60 * 1000 }),
        session({ sessionId: 'agent-touched', lastAt: now - 50 * 60 * 1000, agents: [agent({ id: 'y', lastAt: now - 1000 })] }),
        session({ sessionId: 'running', active: true, lastAt: now - 30 * 60 * 1000 }),
      ],
      now,
      HOUR,
    )
    expect(shown.map(s => s.sessionId)).toEqual(['running', 'agent-touched', 'newer', 'older'])
  })

  test('nests agents under their parent, active first', async () => {
    const tree = ordered([
      agent({ id: 'done', lastAt: 5 }),
      agent({ id: 'p', active: true, lastAt: 1 }),
      agent({ id: 'c', active: true, parentId: 'p', lastAt: 2 }),
    ]).map(({ agent, depth }) => `${agent.id}:${depth}`)
    expect(tree).toEqual(['p:0', 'c:1', 'done:0'])
  })
})

describe('opening a session', () => {
  test('builds the desktop link and the OS opener', async () => {
    const url = desktopLink('local_6c0905fb-84e0')
    expect(url).toBe('claude://code/continue?session=local_6c0905fb-84e0&source=desktop_action')
    expect(openUrlArgv(url, true, false)).toEqual(['rundll32', 'url.dll,FileProtocolHandler', url])
    expect(openUrlArgv(url, false, true)).toEqual(['open', url])
    expect(openUrlArgv(url, false, false)).toEqual(['xdg-open', url])
  })
})

describe('VS Code sessions', () => {
  const id = '8191d9d5-11c7-42f9-af4d-3adc3b8dbfc7'

  test('the extension link carries the session id, and only a valid one', () => {
    expect(vscodeLink(id)).toBe(`vscode://anthropic.claude-code/open?session=${id}`)
    expect(vscodeLink('not-a-uuid')).toBe(null)
  })

  test('focuses the folder window first, then hands it the link', () => {
    const link = vscodeLink(id)!
    expect(vscodeArgvs('d:\dev\ragnar', link, true)).toEqual([
      ['cmd', '/d', '/c', 'code', 'd:\dev\ragnar'],
      ['cmd', '/d', '/c', 'code', '--open-url', link],
    ])
    expect(vscodeArgvs('', link, false)).toEqual([['code', '--open-url', link]])
  })

  test('a folder name cmd would read as syntax is not passed to cmd', () => {
    const link = vscodeLink(id)!
    expect(vscodeArgvs('d:\\R&D', link, true)).toEqual([['cmd', '/d', '/c', 'code', '--open-url', link]])
    expect(vscodeArgvs('/home/me/R&D', link, false)).toEqual([
      ['code', '/home/me/R&D'],
      ['code', '--open-url', link],
    ])
  })
})

describe('agent activity', () => {
  test('reads the prompt, tool calls, messages, answer and times of a subagent', () => {
    const text = [
      line({ type: 'user', timestamp: '2026-12-21T10:00:00Z', message: { content: 'Find where the router reads the config' } }),
      line({ type: 'user', isMeta: true, timestamp: '2026-12-21T10:00:01Z', message: { content: 'meta note' } }),
      line({ type: 'assistant', timestamp: '2026-12-21T10:00:05Z', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'config' } }] } }),
      line({ type: 'assistant', timestamp: '2026-12-21T10:00:09Z', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'D:/x/router.ts' } }] } }),
      line({ type: 'assistant', timestamp: '2026-12-21T10:01:00Z', message: { content: [{ type: 'tool_use', name: 'SendMessage', input: { to: 'reviewer', summary: 'check router.ts' } }] } }),
      line({ type: 'assistant', timestamp: '2026-12-21T10:02:13Z', message: { content: [{ type: 'text', text: 'Found it in router.ts:42.\nDetails follow.' }] } }),
    ].join('\n')
    const a = activityOf(text)
    expect(a.prompt).toBe('Find where the router reads the config')
    expect(a.tools).toBe(3)
    expect(a.recent).toEqual(['Grep: config', 'Read: router.ts', 'SendMessage'])
    expect(a.messages).toEqual([{ to: 'reviewer', text: 'check router.ts' }])
    expect(a.result).toBe('Found it in router.ts:42.')
    expect(durationText(a.endedAt - a.startedAt)).toBe('2m 13s')
  })

  test('the tree draws connectors like a file tree', () => {
    const rows = treeRows([
      agent({ id: 'p', active: true }),
      agent({ id: 'c1', parentId: 'p', lastAt: 2 }),
      agent({ id: 'c2', parentId: 'p', lastAt: 1 }),
      agent({ id: 'other' }),
    ])
    expect(rows.map(r => `${r.prefix}${r.agent.id}`)).toEqual(['├─ p', '│  ├─ c1', '│  └─ c2', '└─ other'])
    expect(rows[2]?.detailPrefix).toBe('│     ')
  })
})
