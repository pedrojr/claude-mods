import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { AgentsSnapshot, AgentView, PaneState, SessionView } from '../types'
import { openAgent, openSession, readSessions, show, shownSessions } from './agents'
import { osLang, T } from './i18n'
import type { Lang } from './i18n'
import { clockText, durationText, treeRows } from './sessions'

const PANE = 'workspace'
const COMMAND = 'workspace'
// How often sessions and agents are read again.
const POLL_MS = 3000
// Columns the docked pane asks for in a fullscreen terminal.
const DOCK_COLUMNS = 64

// Change a tag when its type's fields change: it drops what an earlier version stored.
const agents = atom({ plugin: 'workspace', key: 'agents' } as const, { sessions: [], now: 0 } as AgentsSnapshot, { shape: 'agents-2' })
const pane = atom({ plugin: 'workspace', key: 'pane' } as const, { isOpen: false, closedByPerson: false, showIdle: false, details: {} } as PaneState, {
  shape: 'pane-3',
})
const lang = atom({ plugin: 'workspace', key: 'lang' } as const, 'en' as Lang)

// The pane is a view only: none of its own failures may get in the way of a spawn or a turn.
const ignore = (): void => {}

// The poll timer; a reload drops it with the module, and the next refresh starts it again.
let poller: { cancel: () => void } | null = null
// True while a tick's refresh runs.
let isPolling = false

// Each value is written only when it changed, so an idle poll redraws nothing.
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Reads the sessions and agents again, and starts the poll when it is not running. */
async function refresh($: Engine): Promise<void> {
  const now = await $.clock.now()
  const sessions = await readSessions($, now).catch(() => [] as SessionView[])
  const current = await read($, agents)
  // Redraw only on a change: the rows show no age, so an idle poll draws nothing new.
  if (!same(sessions, current.sessions)) await update($, agents, () => ({ sessions, now }))
  if (!poller) {
    poller = $.clock.every(POLL_MS, () => {
      // A slow read (many transcripts) skips the ticks that come during it, so they do not pile up.
      if (isPolling) return
      isPolling = true
      void refresh($)
        .catch(ignore)
        .finally(() => {
          isPolling = false
        })
    })
  }
}

/** Opens the pane; `asked` is true when the person's own command or press asks for it. */
async function openPane($: Engine, asked: boolean): Promise<string> {
  const t = T[await read($, lang)]
  const opened = await $.ui.open({ id: PANE, title: t.title, columns: DOCK_COLUMNS, ...(asked ? { focus: true } : {}) })
  await update($, pane, state => ({
    ...state,
    isOpen: opened.isPlaced,
    closedByPerson: asked ? false : state.closedByPerson,
  }))
  await refresh($)
  return opened.isPlaced ? t.opened : t.waits(opened.reason)
}

async function openIfApp($: Engine): Promise<void> {
  // Once the person closed the pane it stays closed; the chip's button or /workspace brings it back.
  if ((await read($, pane)).closedByPerson) return
  const surfaces = await $.session.surfaces()
  // The terminal opens the pane only on request; app surfaces open it themselves.
  if (surfaces.some(s => s !== 'terminal')) await openPane($, false)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const l = await osLang($).catch((): Lang => 'en')
    await update($, lang, () => l)
    await $.command.register({
      name: COMMAND,
      description: T[l].command,
      // Runs mid-turn: agents run while the main turn waits on them.
      immediate: true,
    })
    const result = await next(e)
    // Load the list before the first prompt.
    await refresh($).catch(ignore)
    openIfApp($).catch(ignore)
    return result
  })

  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    if (e.surface !== 'terminal') openIfApp($).catch(ignore)
    return result
  })

  on('command.run', { command: COMMAND }, async $ => {
    try {
      return { text: await openPane($, true) }
    } catch (error) {
      return { text: T[await read($, lang)].failed(String(error)) }
    }
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE) {
      await update($, pane, state => ({
        ...state,
        isOpen: false,
        closedByPerson: state.closedByPerson || e.origin.kind === 'person',
      })).catch(ignore)
    }
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    refresh($).catch(ignore)
    openIfApp($).catch(ignore)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    refresh($).catch(ignore)
    return result
  })

  // The way back to a closed pane: a one-line chip above the prompt while something else runs.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, pane)).isOpen) return next(e)
    const { sessions } = await read($, agents)
    const otherSessions = sessions.filter(s => !s.isSelf && s.active).length
    const running = sessions.reduce((n, s) => n + s.agents.filter(a => a.active).length, 0)
    if (otherSessions + running === 0) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const t = T[await read($, lang)]
    const parts = [otherSessions > 0 ? t.otherActive(otherSessions) : null, running > 0 ? t.agentsRunning(running) : null].filter(Boolean)
    // What the plugins beneath drew (usage-bar's line) stays, above the chip.
    const below = await next(e)
    return (
      <Box flexDirection="column">
        {below}
        <Box flexDirection="row">
          <Text color="success">●</Text>
          <Text dimColor> {parts.join(' · ')} </Text>
          <Button key="open-workspace" label={t.chipButton} onPress={() => openPane($, true).catch(ignore)} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const t = T[await read($, lang)]
    const state = await read($, pane)
    const { sessions } = await read($, agents)
    const viewing = e.props.view.agentId

    // This session and whatever runs; idle ones behind "+N idle".
    const { sessions: listed, hidden } = shownSessions(sessions, state.showIdle)
    const runningCount = sessions.reduce((n, s) => n + (s.active ? 1 : 0) + s.agents.filter(a => a.active).length, 0)
    const agentCount = listed.reduce((n, s) => n + s.agents.length, 0)
    const doneCount = listed.reduce((n, s) => n + s.agents.filter(a => a.status === 'done').length, 0)

    const toggleDetails = (id: string, isShown: boolean) =>
      void update($, pane, s => ({ ...s, details: { ...s.details, [id]: !isShown } })).catch(ignore)

    // One line under an agent: its tree rail, a mark, and the text.
    const detail = (key: string, rail: string, mark: string, color: 'suggestion' | 'success' | 'merged' | 'subtle', label: string, text: string) => (
      <Box key={key} flexDirection="row">
        <Text mono color="subtle">
          {rail}
        </Text>
        <Text color={color}>{mark} </Text>
        <Text dimColor>{label} </Text>
        <Text wrap="truncate-end" dimColor={color === 'subtle'}>
          {text}
        </Text>
      </Box>
    )

    const agentRows = (session: SessionView) =>
      treeRows(session.agents).flatMap(({ agent, prefix, detailPrefix }) => {
        const key = `${session.sessionId}:${agent.id}`
        const isViewed = agent.id === viewing
        const isShown = state.details[agent.id] ?? agent.active
        const mark = agent.status === 'running' ? '●' : agent.status === 'failed' ? '✗' : '✓'
        const markColor = agent.status === 'running' ? 'success' : agent.status === 'failed' ? 'error' : 'subtle'
        const took = agent.startedAt && agent.endedAt > agent.startedAt ? durationText(agent.endedAt - agent.startedAt) : null
        const metrics = [
          agent.active ? (agent.startedAt ? t.since(clockText(agent.startedAt)) : null) : (took ?? (agent.status === 'failed' ? t.statusFailed : t.statusDone)),
          agent.tools > 0 ? t.tools(agent.tools) : null,
        ]
          .filter(Boolean)
          .join(' · ')
        const hasDetails = Boolean(agent.prompt || agent.recent.length > 0 || agent.messages.length > 0 || agent.result)
        const rail = `${detailPrefix}${hasDetails && isShown ? '│ ' : '  '}`
        const rows = [
          <Box key={`agent:${key}`} flexDirection="row" justifyContent="space-between">
            <Box flexDirection="row" flexShrink={1}>
              <Text mono color="subtle">
                {prefix}
              </Text>
              <Button key={`open:agent:${key}`} plain onPress={() => void openAgent($, session, agent as AgentView, t.runsIn).catch(ignore)}>
                <Text color={markColor}>{mark}</Text>{' '}
                <Text weight={isViewed ? 'bold' : 'regular'} wrap="truncate-end">
                  {isViewed ? '▶ ' : ''}
                  {agent.label}
                </Text>{' '}
                <Text dimColor>
                  {agent.type}
                  {agent.model ? ` · ${agent.model}` : ''}
                </Text>
              </Button>
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0}>
              <Text dimColor>{metrics}</Text>
              {hasDetails ? (
                <Button key={`details:${key}`} plain onPress={() => toggleDetails(agent.id, isShown)}>
                  <Text dimColor>{isShown ? '▾' : '▸'}</Text>
                </Button>
              ) : null}
            </Box>
          </Box>,
        ]
        if (hasDetails && isShown) {
          if (agent.prompt) rows.push(detail(`ask:${key}`, rail, '↓', 'suggestion', t.asked, agent.prompt))
          if (agent.active && agent.recent.length > 0) rows.push(detail(`tools:${key}`, rail, '⚙', 'subtle', '', agent.recent.join(' → ')))
          for (const [i, m] of agent.messages.entries()) rows.push(detail(`msg:${key}:${i}`, rail, '✉', 'merged', `${t.sent} ${m.to}:`, m.text))
          if (!agent.active && agent.result) rows.push(detail(`result:${key}`, rail, '↑', 'success', t.answered, agent.result))
        }
        return rows
      })

    const summary = [
      runningCount > 0 ? t.running(runningCount) : t.idle,
      t.sessions(listed.length),
      agentCount > 0 ? t.agents(agentCount) : null,
      doneCount > 0 ? t.done(doneCount) : null,
    ]
      .filter(Boolean)
      .join(' · ')

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text>
            <Text color={runningCount > 0 ? 'success' : 'subtle'}>●</Text> <Text dimColor>{summary}</Text>
          </Text>
          <Box flexDirection="row" gap={1}>
            {viewing ? (
              <Button key="main" plain hotkey="m" onPress={() => void show($).catch(ignore)}>
                {t.main}
              </Button>
            ) : null}
            {hidden > 0 || state.showIdle ? (
              <Button key="idle" plain onPress={() => void update($, pane, s => ({ ...s, showIdle: !s.showIdle })).catch(ignore)}>
                <Text dimColor>{state.showIdle ? t.hideIdle : t.moreIdle(hidden)}</Text>
              </Button>
            ) : null}
          </Box>
        </Box>
        {listed.length === 0 && (
          <Box marginTop={1}>
            <Text dimColor>{t.nothing}</Text>
          </Box>
        )}
        {listed.map(session => {
          const isMain = session.isSelf && !viewing
          return (
            <Box
              key={`session:${session.sessionId}`}
              flexDirection="column"
              marginTop={1}
              borderStyle="round"
              borderColor={session.active || session.agents.some(a => a.active) ? 'success' : 'subtle'}
              paddingX={1}
            >
              <Box flexDirection="row" justifyContent="space-between">
                <Box flexShrink={1}>
                  <Button key={`open:session:${session.sessionId}`} plain onPress={() => void openSession($, session, t.runsIn).catch(ignore)}>
                    <Text color={session.active ? 'success' : 'subtle'}>●</Text>{' '}
                    <Text weight={isMain ? 'bold' : 'regular'} wrap="truncate-end">
                      {session.name}
                    </Text>
                  </Button>
                </Box>
                <Text dimColor>{session.isSelf ? t.thisSession : session.entrypoint}</Text>
              </Box>
              {session.active && session.lastLine ? (
                <Box paddingLeft={2}>
                  <Text dimColor wrap="truncate-end">
                    ↳ {session.lastLine}
                  </Text>
                </Box>
              ) : null}
              {agentRows(session)}
            </Box>
          )
        })}
      </Box>
    )
  })
}
