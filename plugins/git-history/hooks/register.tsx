import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { BlameChunk, Commit, CommitFile, Lang, Mode, Snapshot, Target } from '../types'
import { baseName, dirName, gitIn, hunksText, parseDiff, repoRoot } from './git'
import type { Git } from './git'
import { ageText, commitFileDiff, parseRange, readBlame, readCommit, readLineLog, readLog, repoPath, UNCOMMITTED } from './history'
import { osLang, T } from './i18n'

const PANE = 'git-history'
const COMMAND = 'history'
const DOCK_COLUMNS = 88
// Commits listed at most.
const LOG_LIMIT = 150
// Commits of a line range at most.
const LINE_LIMIT = 40
// Lines per blame page.
const PAGE_LINES = 250
// How many recent files the pane offers.
const RECENT = 6
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

const EMPTY: Snapshot = { isLoaded: false, root: null, total: 0, log: [], blame: [], lineLog: [], error: '' }
const TARGET: Target = { path: null, mode: 'log', range: '', page: 0 }

const lang = atom({ plugin: 'git-history', key: 'lang' } as const, 'en' as Lang)
const target = atom({ plugin: 'git-history', key: 'target' } as const, TARGET, { shape: 'target-1' })
const snapshot = atom({ plugin: 'git-history', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const recent = atom({ plugin: 'git-history', key: 'recent' } as const, [] as string[], { shape: 'recent-1' })
const details = atom({ plugin: 'git-history', key: 'details' } as const, {} as Record<string, { body: string; files: CommitFile[] }>, { shape: 'details-1' })
const open = atom({ plugin: 'git-history', key: 'open' } as const, [] as string[], { shape: 'open-1' })
const diffs = atom({ plugin: 'git-history', key: 'diffs' } as const, {} as Record<string, string>, { shape: 'diffs-1' })

const ignore = (): void => {}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

let isOpen = false
// The read under way, and whether the target changed since it started.
let loading: Promise<void> | null = null
let isStale = false
// The repository of the last folder asked about, so each file Claude touches costs no git call.
let known: { cwd: string; root: string | null } | null = null

async function rootOf($: Engine): Promise<string | null> {
  const cwd = await $.session.cwd()
  if (known?.cwd !== cwd) known = { cwd, root: await repoRoot(gitIn($, cwd)) }
  return known.root
}

/** Reads what the target asks for: the log, a blame page or a range's history. */
function load($: Engine): Promise<void> {
  // A call during a read asks for one more: the target may have changed since that one started.
  isStale = true
  loading ??= (async () => {
    try {
      while (isStale) {
        isStale = false
        await readTarget($)
      }
    } finally {
      loading = null
    }
  })()
  return loading
}

async function readTarget($: Engine): Promise<void> {
  known = null
  const root = await rootOf($)
  const next: Snapshot = { ...EMPTY, isLoaded: true, root }
  if (root) {
    const git = gitIn($, root)
    // `read` answers what stood when this event began; an update that changes nothing answers the target of now.
    const tg = await update($, target, x => x)
    const t = T[await read($, lang)]
    if (tg.mode === 'log' || !tg.path) next.log = await readLog(git, { path: tg.path, limit: LOG_LIMIT, graph: true })
    else if (tg.mode === 'blame') {
      const text = await $.fs.read(`${root}/${tg.path}`).catch(() => '')
      next.total = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
      const from = Math.min(tg.page * PAGE_LINES + 1, Math.max(1, next.total))
      const to = Math.min(next.total, from + PAGE_LINES - 1)
      if (next.total > 0) next.blame = await readBlame(git, tg.path, from, to)
    } else {
      const range = parseRange(tg.range)
      if (range) {
        const found = await readLineLog(git, tg.path, range.from, range.to, LINE_LIMIT)
        next.lineLog = found.rows
        next.error = found.error
      } else if (tg.range.trim()) next.error = t.badRange
    }
  }
  if (!same(next, await read($, snapshot))) await update($, snapshot, () => next)
}

async function setTarget($: Engine, fn: (t: Target) => Target): Promise<void> {
  await update($, target, fn)
  await update($, open, () => [])
  await load($)
}

async function openPane($: Engine): Promise<string> {
  const t = T[await read($, lang)]
  const opened = await $.ui.open({ id: PANE, title: t.title, columns: DOCK_COLUMNS, focus: true })
  isOpen = opened.isPlaced
  await load($)
  if (opened.isPlaced) return t.opened
  const snap = await read($, snapshot)
  if (!snap.root) return t.noRepo
  return snap.log.map(c => `${c.short} ${c.subject} (${c.author}, ${c.relative})`).join('\n') || t.noCommits
}

/** `/history [path] [range]`: names the file and, with a range, asks for its line history. */
async function fromArgs($: Engine, args: string): Promise<string | null> {
  const t = T[await read($, lang)]
  const words = args.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  const root = await rootOf($)
  if (!root) return t.noRepo
  const last = words[words.length - 1]!
  const range = words.length > 1 && parseRange(last) ? last : ''
  const raw = range ? words.slice(0, -1).join(' ') : words.join(' ')
  const path = repoPath(root, await $.session.cwd(), raw)
  if (!path) return t.outside(raw)
  await update($, target, (): Target => ({ path, mode: range ? 'lines' : 'log', range, page: 0 }))
  return null
}

async function toggle($: Engine, key: string, loader?: () => Promise<void>): Promise<void> {
  const isOpenRow = (await read($, open)).includes(key)
  await update($, open, list => (isOpenRow ? list.filter(k => k !== key) : [...list, key]))
  if (!isOpenRow && loader) await loader()
}

async function gitOf($: Engine): Promise<Git | null> {
  const root = await rootOf($)
  return root ? gitIn($, root) : null
}

async function loadCommit($: Engine, hash: string): Promise<void> {
  if ((await read($, details))[hash]) return
  const git = await gitOf($)
  if (!git) return
  const d = await readCommit(git, hash)
  await update($, details, all => ({ ...all, [hash]: d }))
}

async function loadDiff($: Engine, hash: string, path: string, orig?: string): Promise<void> {
  const key = `${hash}:${path}`
  if ((await read($, diffs))[key] !== undefined) return
  const git = await gitOf($)
  if (!git) return
  const raw = await commitFileDiff(git, hash, path, orig)
  await update($, diffs, all => ({ ...all, [key]: raw }))
}

/** Remembers a file Claude touched, for the pane's Recent row. */
async function remember($: Engine, filePath: string): Promise<void> {
  const root = await rootOf($)
  if (!root) return
  const path = repoPath(root, await $.session.cwd(), filePath)
  if (!path) return
  const list = await read($, recent)
  if (list[0] === path) return
  await update($, recent, l => [path, ...l.filter(p => p !== path)].slice(0, RECENT))
}

type Heat = 'claude' | 'warning' | 'suggestion' | 'subtle'
/** Newer lines warmer, as VS Code's blame heat. */
function heatOf(time: number, now: number): Heat {
  const days = (now - time) / 86_400_000
  if (days < 7) return 'claude'
  if (days < 30) return 'warning'
  if (days < 180) return 'suggestion'
  return 'subtle'
}

const STATUS_COLOR: Record<string, 'warning' | 'success' | 'error' | 'suggestion'> = { M: 'warning', A: 'success', D: 'error', R: 'suggestion', C: 'suggestion' }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const l = await osLang($)
    await update($, lang, () => l)
    await $.command.register({ name: COMMAND, description: T[l].command, argumentHint: T[l].hint, immediate: true })
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    try {
      const problem = await fromArgs($, e.args ?? '')
      if (problem) return { text: problem }
      return { text: await openPane($) }
    } catch (error) {
      return { text: String(error) }
    }
  })

  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PANE) isOpen = false
    return result
  })

  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (FILE_TOOLS.has(e.tool)) {
      const path = (e as { file_path?: unknown; notebook_path?: unknown }).file_path ?? (e as { notebook_path?: unknown }).notebook_path
      if (typeof path === 'string') void remember($, path).catch(ignore)
    }
    return result
  })

  // A commit made during the turn shows up the next time the pane draws.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (isOpen) void load($).catch(ignore)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code } = $.ui.resolve(e)
    const l = await read($, lang)
    const t = T[l]
    const tg = await read($, target)
    const snap = await read($, snapshot)
    const recentFiles = await read($, recent)
    const opened = await read($, open)
    const info = await read($, details)
    const raws = await read($, diffs)
    const now = await $.clock.now()
    isOpen = true

    if (!snap.isLoaded) {
      void load($).catch(ignore)
      return <Text dimColor>{t.loading}</Text>
    }
    if (!snap.root) return <Text dimColor>{t.noRepo}</Text>

    const mode: Mode = tg.path ? tg.mode : 'log'

    const tab = (m: Mode, label: string) => (
      <Button key={`mode:${m}`} plain={mode === m ? undefined : true} variant={mode === m ? 'primary' : undefined} onPress={() => void setTarget($, s => ({ ...s, mode: m, page: 0 })).catch(ignore)}>
        {label}
      </Button>
    )

    const diffBlock = (key: string, path: string) => {
      const raw = raws[key]
      if (raw === undefined) return <Text dimColor>{t.loading}</Text>
      const shown = hunksText(parseDiff(raw).hunks, 20_000)
      if (!shown.text) return <Text dimColor>{t.noDiff}</Text>
      return (
        <Box flexDirection="column">
          <Code source={shown.text} format="diff" path={path} />
          {shown.cut ? <Text dimColor>{t.cut}</Text> : null}
        </Box>
      )
    }

    /** What an opened commit shows: its message, then its files (or the one file's diff). */
    const commitBody = (hash: string) => {
      const d = info[hash]
      if (!d) return <Text dimColor>{t.loading}</Text>
      const own = tg.path ? d.files.filter(f => f.path === tg.path) : []
      // Before a rename the file has another name here: show the whole commit.
      const files = own.length > 0 ? own : d.files
      return (
        <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
          <Text wrap="wrap">{d.body}</Text>
          <Text dimColor>{t.files(d.files.length)}</Text>
          {files.map(f => {
            const key = `${hash}:${f.path}`
            const isFileOpen = opened.includes(key)
            return (
              <Box key={`cf:${key}`} flexDirection="column">
                <Box flexDirection="row" justifyContent="space-between">
                  <Button key={`cfile:${key}`} plain onPress={() => void toggle($, key, () => loadDiff($, hash, f.path, f.orig)).catch(ignore)}>
                    <Text dimColor>{isFileOpen ? '▾ ' : '▸ '}</Text>
                    {baseName(f.path)}
                    {dirName(f.path) ? <Text dimColor> {dirName(f.path)}</Text> : null}
                  </Button>
                  <Box flexDirection="row" gap={2}>
                    {f.status !== 'D' ? (
                      <Button key={`cblame:${key}`} plain onPress={() => void setTarget($, () => ({ path: f.path, mode: 'blame', range: '', page: 0 })).catch(ignore)}>
                        <Text dimColor>{t.blameIt}</Text>
                      </Button>
                    ) : null}
                    <Text color={STATUS_COLOR[f.status] ?? 'subtle'} weight="bold">
                      {f.status}
                    </Text>
                  </Box>
                </Box>
                {isFileOpen ? <Box paddingLeft={2}>{diffBlock(key, f.path)}</Box> : null}
              </Box>
            )
          })}
        </Box>
      )
    }

    const commitRow = (c: Commit) => {
      const isOpenRow = opened.includes(c.hash)
      return (
        <Box key={`c:${c.hash}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexDirection="row" flexShrink={1}>
              {c.graph ? (
                <Text mono color="subtle">
                  {c.graph}{' '}
                </Text>
              ) : null}
              <Button key={`commit:${c.hash}`} plain onPress={() => void toggle($, c.hash, () => loadCommit($, c.hash)).catch(ignore)}>
                <Text color={heatOf(c.time, now)} mono>
                  {c.short}
                </Text>{' '}
                <Text wrap="truncate-end">{c.subject}</Text>
                {c.refs ? <Text color="merged"> ({c.refs})</Text> : null}
              </Button>
            </Box>
            <Text dimColor wrap="truncate-end">
              {c.author} · {c.relative}
            </Text>
          </Box>
          {c.graphAfter.map((g, i) => (
            <Text key={`g:${c.hash}:${i}`} mono color="subtle">
              {g}
            </Text>
          ))}
          {isOpenRow ? commitBody(c.hash) : null}
        </Box>
      )
    }

    const blameChunk = (b: BlameChunk) => {
      const isNew = b.hash === UNCOMMITTED
      const isOpenRow = opened.includes(`b:${b.hash}:${b.start}`)
      return (
        <Box key={`b:${b.hash}:${b.start}`} flexDirection="column" marginTop={1}>
          <Button
            key={`bh:${b.hash}:${b.start}`}
            plain
            onPress={() => (isNew ? undefined : void toggle($, `b:${b.hash}:${b.start}`, () => loadCommit($, b.hash)).catch(ignore))}
          >
            <Text color={isNew ? 'success' : heatOf(b.time, now)}>▍</Text>
            <Text color={isNew ? 'success' : heatOf(b.time, now)} mono>
              {isNew ? t.uncommitted : b.short}
            </Text>
            {isNew ? null : (
              <Text dimColor>
                {' '}
                {b.author} · {t.ago(ageText(b.time, now, l))} ·{' '}
              </Text>
            )}
            {isNew ? null : <Text wrap="truncate-end">{b.summary}</Text>}
          </Button>
          {isOpenRow ? commitBody(b.hash) : null}
          <Code source={b.lines.join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '�')} path={tg.path ?? ''} startLine={b.start} />
        </Box>
      )
    }

    const pages = Math.max(1, Math.ceil(snap.total / PAGE_LINES))
    const from = tg.page * PAGE_LINES + 1
    const to = Math.min(snap.total, from + PAGE_LINES - 1)

    return (
      <Box flexDirection="column">
        <Input
          key="path"
          placeholder={t.file}
          value={tg.path ?? ''}
          submitLabel="open"
          onSubmit={value => {
            void (async () => {
              const root = await rootOf($)
              if (!root) return
              const raw = value.trim()
              const path = raw ? repoPath(root, await $.session.cwd(), raw) : null
              if (raw && !path) return void (await $.ui.toast(t.outside(raw)))
              await setTarget($, s => ({ ...s, path, mode: path ? s.mode : 'log', page: 0 }))
            })().catch(ignore)
          }}
        />
        <Box flexDirection="row" gap={2} flexWrap="wrap">
          <Text dimColor>{t.recent}</Text>
          <Button key="repo" plain dimColor={tg.path !== null} onPress={() => void setTarget($, s => ({ ...s, path: null, mode: 'log' })).catch(ignore)}>
            {t.repo}
          </Button>
          {recentFiles.map(p => (
            <Button key={`recent:${p}`} plain dimColor={tg.path !== p} onPress={() => void setTarget($, s => ({ ...s, path: p, page: 0 })).catch(ignore)}>
              {baseName(p)}
            </Button>
          ))}
        </Box>
        <Box flexDirection="row" gap={1} marginTop={1}>
          {tab('log', t.log)}
          {tg.path ? tab('blame', t.blame) : null}
          {tg.path ? tab('lines', t.lines) : null}
          {tg.path ? (
            <Text dimColor wrap="truncate-start">
              {' '}
              {tg.path}
            </Text>
          ) : null}
        </Box>

        {mode === 'log' ? (
          <Box flexDirection="column" marginTop={1}>
            {snap.log.length === 0 ? <Text dimColor>{t.noCommits}</Text> : snap.log.map(commitRow)}
            {snap.log.length >= LOG_LIMIT ? <Text dimColor>{t.more(LOG_LIMIT)}</Text> : null}
          </Box>
        ) : null}

        {mode === 'blame' ? (
          <Box flexDirection="column" marginTop={1}>
            <Box flexDirection="row" gap={2}>
              <Button key="prev" plain dimColor={tg.page === 0} onPress={() => (tg.page > 0 ? void setTarget($, s => ({ ...s, page: s.page - 1 })).catch(ignore) : undefined)}>
                {t.prev}
              </Button>
              <Text dimColor>{snap.total > 0 ? t.page(from, to, snap.total) : t.noCommits}</Text>
              <Button key="next" plain dimColor={tg.page >= pages - 1} onPress={() => (tg.page < pages - 1 ? void setTarget($, s => ({ ...s, page: s.page + 1 })).catch(ignore) : undefined)}>
                {t.next}
              </Button>
            </Box>
            {snap.blame.map(blameChunk)}
          </Box>
        ) : null}

        {mode === 'lines' ? (
          <Box flexDirection="column" marginTop={1}>
            <Input
              key="range"
              placeholder={t.range}
              value={tg.range}
              submitLabel="show"
              onSubmit={value => void setTarget($, s => ({ ...s, range: value })).catch(ignore)}
            />
            {snap.error ? <Text color="error">{snap.error}</Text> : null}
            {snap.lineLog.map(({ commit, diff }) => (
              <Box key={`l:${commit.hash}`} flexDirection="column" marginTop={1}>
                <Text>
                  <Text color={heatOf(commit.time, now)} mono>
                    {commit.short}
                  </Text>{' '}
                  {commit.subject}
                  <Text dimColor>
                    {' '}
                    · {commit.author} · {commit.relative}
                  </Text>
                </Text>
                {(() => {
                  const shown = hunksText(parseDiff(diff).hunks, 12_000)
                  return shown.text ? <Code source={shown.text} format="diff" path={tg.path ?? ''} /> : <Text dimColor>{t.noDiff}</Text>
                })()}
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
    )
  })
}
