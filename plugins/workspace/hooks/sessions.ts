// Pure helpers: parsing what Claude Code keeps on disk for each session.
//   <config>/sessions/<pid>.json                              one per open session
//   <config>/projects/<slug>/<sessionId>.jsonl                its transcript
//   <config>/projects/<slug>/<sessionId>/subagents/agent-<id>.jsonl | .meta.json

import type { AgentView, SessionView } from '../types'

/** A registry entry: what the pane needs from `<config>/sessions/<pid>.json`. */
export type RegistryRow = {
  sessionId: string
  hostSessionId: string | null
  name: string
  cwd: string
  entrypoint: string
  busy: boolean
}

type RegistryEntry = {
  pid?: number
  sessionId?: string
  hostSessionId?: string
  cwd?: string
  name?: string
  status?: string
  entrypoint?: string
}

const BUSY = new Set(['busy', 'running', 'working', 'waiting'])

/** Parses one registry file; null when it is not a session entry. */
export function parseRegistry(text: string): RegistryRow | null {
  let entry: RegistryEntry
  try {
    entry = JSON.parse(text) as RegistryEntry
  } catch {
    return null
  }
  if (typeof entry.sessionId !== 'string' || typeof entry.pid !== 'number') return null
  const cwd = typeof entry.cwd === 'string' ? entry.cwd : ''
  return {
    sessionId: entry.sessionId,
    hostSessionId: typeof entry.hostSessionId === 'string' && /^local_[A-Za-z0-9-]{1,64}$/.test(entry.hostSessionId) ? entry.hostSessionId : null,
    name: entry.name?.trim() || folderOf(cwd) || entry.sessionId.slice(0, 8),
    cwd,
    entrypoint: surfaceLabel(entry.entrypoint),
    busy: BUSY.has(entry.status ?? ''),
  }
}

/** A subagent's `agent-<id>.meta.json`. */
export type AgentMeta = { label: string; type: string; finished: boolean; model: string | null }

export function parseAgentMeta(text: string): AgentMeta | null {
  try {
    const meta = JSON.parse(text) as { description?: string; agentType?: string; finished?: boolean; model?: string }
    return {
      label: meta.description?.trim() || meta.agentType || 'agent',
      type: meta.agentType ?? 'agent',
      finished: meta.finished === true,
      model: typeof meta.model === 'string' ? meta.model.replace(/^claude-/, '') : null,
    }
  } catch {
    return null
  }
}

/** The agent id in `agent-<id>.jsonl`; null for any other file. */
export function agentIdOf(fileName: string): string | null {
  const match = /^agent-([A-Za-z0-9_-]+)\.jsonl$/.exec(fileName)
  return match ? match[1]! : null
}

/** The last segment of a path, either separator. */
export function folderOf(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

export function surfaceLabel(entrypoint: string | undefined): string {
  switch (entrypoint) {
    case 'claude-desktop':
      return 'desktop'
    case 'claude-vscode':
      return 'VS Code'
    case 'cli':
      return 'CLI'
    case undefined:
      return '?'
    default:
      return entrypoint.replace(/^claude-/, '')
  }
}

/** The folder name Claude Code files a project's transcripts under: each non-alphanumeric becomes `-`. */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

const MAX_LINE = 80

function clip(text: string): string {
  // Markdown marks read as noise in one plain line.
  const line = text
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line
}

/** A short phrase for one tool call: the tool and what it acts on. */
export function describeTool(name: string, input: Record<string, unknown>): string {
  const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
  const path = str('file_path') ?? str('notebook_path')
  const target =
    str('description') ?? (path && folderOf(path)) ?? str('pattern') ?? str('url') ?? str('query') ?? str('skill') ?? str('command') ?? str('prompt')
  const tool = name.startsWith('mcp__') ? (name.split('__').pop() ?? name) : name
  return clip(target ? `${tool}: ${target}` : tool)
}

type Block = { type?: string; name?: string; input?: Record<string, unknown>; text?: string }
type Line = { type?: string; isSidechain?: boolean; message?: { content?: string | Block[] } }

/**
 * What a transcript did last: its last tool call, else the first line of its
 * last reply, else its last prompt. `sidechain` reads a subagent's own file,
 * whose lines are all marked as side-chain.
 */
export function lastLineOf(text: string, sidechain = false): string | null {
  const lines = text.split('\n')
  let prompt: string | null = null
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 400); i -= 1) {
    const raw = lines[i]
    if (!raw || raw[0] !== '{') continue
    let line: Line
    try {
      line = JSON.parse(raw) as Line
    } catch {
      continue
    }
    if (line.isSidechain && !sidechain) continue
    const content = line.message?.content
    if (line.type === 'assistant' && Array.isArray(content)) {
      for (let j = content.length - 1; j >= 0; j -= 1) {
        const block = content[j]!
        if (block.type === 'tool_use' && block.name) return describeTool(block.name, block.input ?? {})
        if (block.type === 'text' && block.text?.trim()) return clip(block.text.trim().split('\n')[0]!)
      }
    }
    if (line.type === 'user' && prompt === null) {
      if (typeof content === 'string' && content.trim() && !content.startsWith('<')) prompt = clip(content)
      else if (Array.isArray(content)) {
        const block = content.find(b => b.type === 'text' && b.text?.trim() && !b.text.startsWith('<'))
        if (block?.text) prompt = clip(block.text)
      }
    }
  }
  return prompt
}

/** Whether an item belongs in the pane: running, or its prompt cache still warm. */
export function isShown(item: { active: boolean; lastAt: number }, now: number, ttlMs: number): boolean {
  return item.active || now - item.lastAt < ttlMs
}

/**
 * Keeps what is active or warm, a session when it or any of its agents is,
 * the most recent first: what runs counts as `now`.
 */
export function visible(sessions: readonly SessionView[], now: number, ttlMs: number): SessionView[] {
  return sessions
    .map(session => ({ ...session, agents: session.agents.filter(agent => isShown(agent, now, ttlMs)) }))
    .filter(session => isShown(session, now, ttlMs) || session.agents.length > 0)
    .sort((a, b) => recency(b, now) - recency(a, now))
}

/** When a session last did anything: its own transcript or any agent's, `now` while one runs. */
const recency = (session: SessionView, now: number): number =>
  Math.max(...[session, ...session.agents].map(item => (item.active ? now : item.lastAt)))

/** Orders agents as a tree: each parent followed by its children, active first. */
export function ordered(agents: readonly AgentView[]): { agent: AgentView; depth: number }[] {
  const ids = new Set(agents.map(agent => agent.id))
  const children = new Map<string | null, AgentView[]>()
  for (const agent of agents) {
    const parent = agent.parentId && ids.has(agent.parentId) ? agent.parentId : null
    children.set(parent, [...(children.get(parent) ?? []), agent])
  }
  const out: { agent: AgentView; depth: number }[] = []
  const walk = (parent: string | null, depth: number) => {
    const level = [...(children.get(parent) ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || b.lastAt - a.lastAt)
    for (const agent of level) {
      out.push({ agent, depth })
      walk(agent.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** The argv that hands a URL to the OS, by platform. */
export function openUrlArgv(url: string, isWindows: boolean, isMac: boolean): string[] {
  if (isWindows) return ['rundll32', 'url.dll,FileProtocolHandler', url]
  return [isMac ? 'open' : 'xdg-open', url]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The Claude Code extension's link that opens one of its sessions in VS Code; null for an id it would refuse. */
export function vscodeLink(sessionId: string): string | null {
  return UUID.test(sessionId) ? `vscode://anthropic.claude-code/open?session=${sessionId}` : null
}

/**
 * The `code` command lines that bring a VS Code session to the front: first
 * the window of its folder (focused when open, opened when not), then the
 * extension's link, which VS Code hands to the window just focused.
 */
export function vscodeArgvs(cwd: string, link: string, isWindows: boolean): string[][] {
  // `code` is a .cmd script on Windows, run through cmd.
  const code = isWindows ? ['cmd', '/d', '/c', 'code'] : ['code']
  // cmd reads `&`, `|`, `<`, `>`, `^`, `%`, `!` and quotes in a folder name ("R&D") as its own
  // syntax: such a folder is not focused first, and the link alone opens the session.
  const isSafe = cwd !== '' && !(isWindows && /[&|<>^%!"]/.test(cwd))
  return [
    ...(isSafe ? [[...code, cwd]] : []),
    [...code, '--open-url', link],
  ]
}

/** The desktop app's link that brings one of its sessions to the front. */
export function desktopLink(hostSessionId: string): string {
  return `claude://code/continue?session=${encodeURIComponent(hostSessionId)}&source=desktop_action`
}

/** What a subagent's own transcript says about its work: the ask, its tools, its messages and its answer. */
export type Activity = {
  lastLine: string | null
  /** The prompt its parent sent it. */
  prompt: string | null
  /** The first line of its last reply: what it hands back once done. */
  result: string | null
  /** Tool calls made. */
  tools: number
  /** Its last few tool calls, oldest first. */
  recent: string[]
  /** Messages it sent to other agents (SendMessage). */
  messages: { to: string; text: string }[]
  /** Epoch ms of its first and last transcript lines; 0 when unknown. */
  startedAt: number
  endedAt: number
}

const RECENT_TOOLS = 3
const MAX_MESSAGES = 3

type TimedLine = Line & { timestamp?: string; isMeta?: boolean }

/** Reads a subagent transcript whole (they stay small) for the pane's detail lines. */
export function activityOf(text: string): Activity {
  const out: Activity = { lastLine: null, prompt: null, result: null, tools: 0, recent: [], messages: [], startedAt: 0, endedAt: 0 }
  for (const raw of text.split('\n')) {
    if (!raw || raw[0] !== '{') continue
    let line: TimedLine
    try {
      line = JSON.parse(raw) as TimedLine
    } catch {
      continue
    }
    const at = line.timestamp ? Date.parse(line.timestamp) : NaN
    if (!Number.isNaN(at)) {
      if (!out.startedAt) out.startedAt = at
      out.endedAt = at
    }
    const content = line.message?.content
    if (line.type === 'user' && out.prompt === null && !line.isMeta) {
      if (typeof content === 'string' && content.trim() && !content.startsWith('<')) out.prompt = clip(content)
      else if (Array.isArray(content)) {
        const block = content.find(b => b.type === 'text' && b.text?.trim() && !b.text.startsWith('<'))
        if (block?.text) out.prompt = clip(block.text)
      }
    }
    if (line.type !== 'assistant' || !Array.isArray(content)) continue
    for (const block of content) {
      if (block.type === 'tool_use' && block.name) {
        out.tools += 1
        const said = describeTool(block.name, block.input ?? {})
        out.recent = [...out.recent, said].slice(-RECENT_TOOLS)
        out.lastLine = said
        if (block.name === 'SendMessage') {
          const input = block.input ?? {}
          const to = typeof input.to === 'string' ? input.to : typeof input.recipient === 'string' ? input.recipient : '?'
          const body = [input.summary, input.message, input.content].find(v => typeof v === 'string') as string | undefined
          out.messages = [...out.messages, { to, text: clip(body ?? '') }].slice(-MAX_MESSAGES)
        }
      } else if (block.type === 'text' && block.text?.trim()) {
        out.result = clip(block.text.trim().split('\n')[0]!)
        out.lastLine = out.result
      }
    }
  }
  return out
}

/** One agent of the tree with the connector glyphs drawn before it and before its detail lines. */
export type TreeRow = { agent: AgentView; depth: number; prefix: string; detailPrefix: string }

/** Orders agents as `ordered` does and adds `├─`, `└─` and `│` connectors, as a file tree draws them. */
export function treeRows(agents: readonly AgentView[]): TreeRow[] {
  const ids = new Set(agents.map(agent => agent.id))
  const children = new Map<string | null, AgentView[]>()
  for (const agent of agents) {
    const parent = agent.parentId && ids.has(agent.parentId) ? agent.parentId : null
    children.set(parent, [...(children.get(parent) ?? []), agent])
  }
  const out: TreeRow[] = []
  const walk = (parent: string | null, rails: string) => {
    const level = [...(children.get(parent) ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || b.lastAt - a.lastAt)
    level.forEach((agent, i) => {
      const isLast = i === level.length - 1
      out.push({ agent, depth: rails.length / 3, prefix: `${rails}${isLast ? '└─ ' : '├─ '}`, detailPrefix: `${rails}${isLast ? '   ' : '│  '}` })
      walk(agent.id, `${rails}${isLast ? '   ' : '│  '}`)
    })
  }
  walk(null, '')
  return out
}

/** `45s`, `2m 13s`, `1h 05m`. */
export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** `14:05` in the machine's local time. */
export function clockText(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
