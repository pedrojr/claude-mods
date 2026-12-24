import type { EngineInterface as Engine } from 'claude-code'

import type { AgentView, SessionView } from '../types'
import {
  activityOf,
  agentIdOf,
  desktopLink,
  folderOf,
  lastLineOf,
  openUrlArgv,
  parseAgentMeta,
  parseRegistry,
  projectSlug,
  visible,
  vscodeArgvs,
  vscodeLink,
} from './sessions'
import type { Activity, AgentMeta, RegistryRow } from './sessions'

// Prompt cache lifetime: 1 hour on subscriptions, 5 minutes on some API setups.
export const CACHE_TTL_MS = 60 * 60 * 1000
// Transcripts larger than this are not read.
const MAX_TRANSCRIPT_BYTES = 40 * 1024 * 1024
// `$.fs.read` answers up to 4 MiB a call; a larger file is read by ranges.
const MAX_READ_BYTES = 4 * 1024 * 1024 - 1
// What a session did last is at the end of its transcript, which can hold many megabytes.
const TAIL_BYTES = 256 * 1024
// Past this many entries a cache is emptied; the next poll re-reads only what it draws.
const MAX_CACHED = 500

// Where things are on this machine, found once.
let host: { configDir: string; isWindows: boolean; isMac: boolean } | null = null

// Each transcript's last line and each agent's meta, re-read only when the file changes.
const lineCache = new Map<string, { mtimeMs: number; line: string | null }>()
const metaCache = new Map<string, { mtimeMs: number; meta: AgentMeta | null }>()
const activityCache = new Map<string, { mtimeMs: number; activity: Activity | null }>()

const NO_ACTIVITY: Activity = { lastLine: null, prompt: null, result: null, tools: 0, recent: [], messages: [], startedAt: 0, endedAt: 0 }

async function findHost($: Engine): Promise<typeof host> {
  if (host) return host
  const [explicit, home, profile, os] = await Promise.all([
    $.env.get('CLAUDE_CONFIG_DIR'),
    $.env.get('HOME'),
    $.env.get('USERPROFILE'),
    $.env.get('OS'),
  ])
  const base = home ?? profile
  const configDir = explicit ?? (base ? `${base.replace(/[\\/]+$/, '')}/.claude` : null)
  if (!configDir) return null
  host = { configDir, isWindows: os === 'Windows_NT', isMac: (home ?? '').startsWith('/Users/') }
  return host
}

/** The end of a transcript: at most `bytes` of it, from the first whole line on. */
async function readTail($: Engine, path: string, size: number, bytes: number): Promise<string> {
  if (size <= bytes) return $.fs.read(path)
  const text = await $.fs.read(path, { offset: size - bytes, length: bytes })
  return text.slice(text.indexOf('\n') + 1)
}

/** A whole file, by ranges when it is over what one read takes. */
async function readWhole($: Engine, path: string, size: number): Promise<string> {
  if (size <= MAX_READ_BYTES) return $.fs.read(path)
  let text = ''
  for (let offset = 0; offset < size; offset += MAX_READ_BYTES) text += await $.fs.read(path, { offset, length: MAX_READ_BYTES })
  return text
}

/** The last line of a transcript, from the cache while the file is unchanged. */
async function lineOf($: Engine, path: string, mtimeMs: number, size: number, sidechain: boolean): Promise<string | null> {
  const cached = lineCache.get(path)
  if (cached && cached.mtimeMs === mtimeMs) return cached.line
  let line = lastLineOf(await readTail($, path, size, TAIL_BYTES), sidechain)
  // One long tool result can fill the tail: look further back once.
  if (line === null && size > TAIL_BYTES) line = lastLineOf(await readTail($, path, size, MAX_READ_BYTES), sidechain)
  lineCache.set(path, { mtimeMs, line })
  return line
}

/** A subagent's prompt, tools, messages and answer, from the cache while its file is unchanged. */
async function activityFor($: Engine, path: string, mtimeMs: number, size: number): Promise<Activity | null> {
  const cached = activityCache.get(path)
  if (cached && cached.mtimeMs === mtimeMs) return cached.activity
  const activity = size > MAX_TRANSCRIPT_BYTES ? null : activityOf(await readWhole($, path, size))
  activityCache.set(path, { mtimeMs, activity })
  return activity
}

async function metaOf($: Engine, path: string, mtimeMs: number): Promise<AgentMeta | null> {
  const cached = metaCache.get(path)
  if (cached && cached.mtimeMs === mtimeMs) return cached.meta
  const meta = parseAgentMeta(await $.fs.read(path))
  metaCache.set(path, { mtimeMs, meta })
  return meta
}

/** A session's subagents, from `<sessionId>/subagents/`; only the warm ones are read. */
async function agentsOf($: Engine, dir: string, now: number): Promise<AgentView[]> {
  let entries: readonly { name: string; kind: string; size: number; mtimeMs: number }[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return []
  }
  const metaTimes = new Map(entries.filter(e => e.name.endsWith('.meta.json')).map(e => [e.name, e.mtimeMs]))
  const views = await Promise.all(
    entries.map(async (entry): Promise<AgentView | null> => {
      const id = agentIdOf(entry.name)
      if (!id) return null
      const metaName = `agent-${id}.meta.json`
      const meta = metaTimes.has(metaName) ? await metaOf($, `${dir}/${metaName}`, metaTimes.get(metaName)!).catch(() => null) : null
      // One that stopped writing for as long as a cache lives was cut off (a crash, a closed app): its file never says so.
      const active = meta ? !meta.finished && now - entry.mtimeMs < CACHE_TTL_MS : false
      // Cold and finished: not drawn, so not read.
      if (!active && now - entry.mtimeMs >= CACHE_TTL_MS) return null
      const activity = (await activityFor($, `${dir}/${entry.name}`, entry.mtimeMs, entry.size).catch(() => null)) ?? NO_ACTIVITY
      return {
        id,
        label: meta?.label ?? id,
        type: meta?.type ?? 'agent',
        active,
        lastAt: entry.mtimeMs,
        lastLine: activity.lastLine,
        parentId: null,
        status: active ? 'running' : 'done',
        model: meta?.model ?? null,
        prompt: activity.prompt,
        result: activity.result,
        tools: activity.tools,
        recent: activity.recent,
        messages: activity.messages,
        startedAt: activity.startedAt,
        endedAt: activity.endedAt,
      }
    }),
  )
  return views.filter((view): view is AgentView => view !== null)
}

/** Every open session on this machine with its warm agents, from Claude Code's own files. */
export async function readSessions($: Engine, now: number): Promise<SessionView[]> {
  if (lineCache.size > MAX_CACHED) lineCache.clear()
  if (metaCache.size > MAX_CACHED) metaCache.clear()
  if (activityCache.size > MAX_CACHED) activityCache.clear()
  const found = await findHost($)
  if (!found) return []
  const { configDir } = found
  const [selfId, list] = await Promise.all([$.session.id(), $.agent.list().catch(() => [])])
  const live = new Map(list.map(agent => [agent.id, agent]))
  let entries: readonly { name: string; kind: string }[]
  try {
    entries = await $.fs.list(`${configDir}/sessions`)
  } catch {
    return []
  }
  const sessions = await Promise.all(
    entries
      .filter(entry => entry.kind === 'file' && entry.name.endsWith('.json'))
      .map(async (entry): Promise<SessionView | null> => {
        let row: RegistryRow | null
        try {
          row = parseRegistry(await $.fs.read(`${configDir}/sessions/${entry.name}`))
        } catch {
          return null
        }
        if (!row) return null
        const isSelf = row.sessionId === selfId
        const base = `${configDir}/projects/${projectSlug(row.cwd)}/${row.sessionId}`
        let lastAt = 0
        let lastLine: string | null = null
        try {
          const stat = await $.fs.stat(`${base}.jsonl`)
          lastAt = stat.mtimeMs
          // A cold, idle session is not drawn unless an agent of its own is warm.
          if (row.busy || isSelf || now - lastAt < CACHE_TTL_MS) lastLine = await lineOf($, `${base}.jsonl`, stat.mtimeMs, stat.size, false)
        } catch {
          // No transcript yet: a session that has not been prompted.
        }
        const coldSession = !row.busy && !isSelf && now - lastAt >= CACHE_TTL_MS
        let agents = coldSession && lastAt > 0 ? [] : await agentsOf($, `${base}/subagents`, now)
        if (isSelf) {
          // This session's own engine knows its agents' live status and nesting.
          agents = agents.map(agent => {
            const info = live.get(agent.id)
            if (!info) return agent
            const active = !['completed', 'failed', 'killed'].includes(info.status)
            const status = active ? 'running' : info.status === 'completed' ? 'done' : 'failed'
            return { ...agent, label: info.description || agent.label, active, status, parentId: info.parentId ?? null }
          })
          // One just spawned may have no file yet.
          const filed = new Set(agents.map(agent => agent.id))
          for (const info of list) {
            if (filed.has(info.id) || ['completed', 'failed', 'killed'].includes(info.status)) continue
            agents.push({
              ...NO_ACTIVITY,
              id: info.id,
              label: info.description || info.name || info.type,
              type: info.type,
              active: true,
              lastAt: now,
              parentId: info.parentId ?? null,
              status: 'running',
              model: null,
              startedAt: now,
            })
          }
        }
        return {
          sessionId: row.sessionId,
          hostSessionId: row.hostSessionId,
          name: row.name,
          cwd: row.cwd,
          entrypoint: row.entrypoint,
          isSelf,
          active: row.busy,
          lastAt,
          lastLine,
          agents,
        }
      }),
  )
  return visible(
    sessions.filter((session): session is SessionView => session !== null),
    now,
    CACHE_TTL_MS,
  )
}

/** Puts this session's main conversation, or one of its agents, in the main view. */
export async function show($: Engine, agentId?: string): Promise<boolean> {
  const moved = await $.ui.view(agentId ? { agentId } : {})
  return !moved.deny
}

/** Brings a session to the front: this one's view, or another desktop session through the app's link. */
export async function openSession($: Engine, session: SessionView, runsIn: (name: string, where: string, folder: string) => string): Promise<void> {
  if (session.isSelf) {
    await show($)
    return
  }
  const found = await findHost($)
  if (session.hostSessionId && found) {
    // A launcher that cannot run falls through to the toast below.
    const result = await $.process
      .run(openUrlArgv(desktopLink(session.hostSessionId), found.isWindows, found.isMac))
      .catch(() => null)
    if (result?.exitCode === 0) return
  }
  const link = session.entrypoint === 'VS Code' ? vscodeLink(session.sessionId) : null
  if (link && found) {
    let ok = true
    for (const argv of vscodeArgvs(session.cwd, link, found.isWindows)) {
      const result = await $.process.run(argv).catch(() => null)
      if (result?.exitCode !== 0) {
        ok = false
        break
      }
    }
    if (ok) return
  }
  await $.ui.toast(runsIn(session.name, session.entrypoint, folderOf(session.cwd)))
}

export async function openAgent($: Engine, session: SessionView, agent: AgentView, runsIn: Parameters<typeof openSession>[2]): Promise<void> {
  if (session.isSelf && (await show($, agent.id))) return
  await openSession($, session, runsIn)
}

/**
 * What the Agents section lists: every session `readSessions` kept (running, or
 * its prompt cache still warm), in its order. Idle agents (warm cache, nothing
 * running) only with `showIdle`; `hidden` counts the ones left out.
 */
export function shownSessions(sessions: readonly SessionView[], showIdle: boolean): { sessions: SessionView[]; hidden: number } {
  let hidden = 0
  const shown = sessions.map(session => {
    const agents = showIdle ? session.agents : session.agents.filter(agent => agent.active)
    hidden += session.agents.length - agents.length
    return { ...session, agents }
  })
  return { sessions: shown, hidden }
}
