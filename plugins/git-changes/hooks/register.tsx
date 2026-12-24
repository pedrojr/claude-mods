import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register, RenderChildren } from 'claude-code'

import type { FileRow, Lang, Side, Snapshot, ViewState } from '../types'
import { applyHunk, commit, diffOf, discard, isStaged, isUnstaged, isUntracked, keyPath, keySide, letterOf, pathsOf, rowKey, stage, unstage } from './changes'
import type { HunkAction } from './changes'
import { baseName, countLines, dirName, gitIn, hunksText, parseDiff, readStatus, repoRoot } from './git'
import type { Git } from './git'
import { osLang, T } from './i18n'

const PANE = 'git-changes'
const COMMAND = 'changes'
// Columns the docked pane asks for in a fullscreen terminal.
const DOCK_COLUMNS = 72
// How often the repository is read again while the pane is open.
const POLL_MS = 4000
// Tools whose call may change files.
const WRITERS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'])

const EMPTY: Snapshot = { isLoaded: false, root: null, branch: '', ahead: 0, behind: 0, hasUpstream: false, files: [] }

// Change a tag when its type's fields change: it drops what an earlier version stored.
const lang = atom({ plugin: 'git-changes', key: 'lang' } as const, 'en' as Lang)
const snapshot = atom({ plugin: 'git-changes', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const view = atom({ plugin: 'git-changes', key: 'view' } as const, { open: [], folded: [], message: '' } as ViewState, { shape: 'view-1' })
const diffs = atom({ plugin: 'git-changes', key: 'diffs' } as const, {} as Record<string, string>, { shape: 'diffs-1' })

const ignore = (): void => {}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

let poller: { cancel: () => void } | null = null
let isOpen = false
// The read under way, and whether something changed since it started.
let reading: Promise<void> | null = null
let isStale = false

/** git at the repository's top folder, or null outside a repository. */
async function gitOf($: Engine): Promise<Git | null> {
  const snap = await read($, snapshot)
  if (snap.root) return gitIn($, snap.root)
  const cwd = await $.session.cwd()
  const root = await repoRoot(gitIn($, cwd))
  return root ? gitIn($, root) : null
}

/** Reads status and the open rows' diffs again; writes only what changed, so an idle poll redraws nothing. */
function refresh($: Engine): Promise<void> {
  // A call during a read asks for one more read, so an action's own result is never missed.
  isStale = true
  reading ??= (async () => {
    try {
      while (isStale) {
        isStale = false
        await readAll($)
      }
    } finally {
      reading = null
    }
  })()
  return reading
}

async function readAll($: Engine): Promise<void> {
  const cwd = await $.session.cwd()
  const root = await repoRoot(gitIn($, cwd))
  const next: Snapshot = { ...EMPTY, isLoaded: true, root }
  if (root) {
    const git = gitIn($, root)
    const status = await readStatus(git)
    if (status) {
      next.branch = status.branch
      next.ahead = status.ahead
      next.behind = status.behind
      next.hasUpstream = status.upstream !== null
      next.files = status.files.map(f => ({ path: f.path, ...(f.orig ? { orig: f.orig } : {}), index: f.index, work: f.work, conflict: f.conflict }))
    }
    // Rows still open keep their diff fresh; rows whose file left that side close.
    const isThere = (key: string) => next.files.some(f => f.path === keyPath(key) && (keySide(key) === 's' ? isStaged(f) : isUnstaged(f) || f.conflict))
    const v = await read($, view)
    const still = v.open.filter(isThere)
    if (!same(still, v.open)) await update($, view, s => ({ ...s, open: s.open.filter(isThere) }))
    const fresh: Record<string, string> = {}
    for (const key of still) {
      const f = next.files.find(x => x.path === keyPath(key))
      if (f) fresh[key] = await diffOf(git, f, keySide(key))
    }
    // A row opened during this read put its own diff here: it stays.
    const { open } = await read($, view)
    const kept = Object.entries(await read($, diffs)).filter(([key]) => open.includes(key) && !(key in fresh))
    const all = { ...Object.fromEntries(kept), ...fresh }
    if (!same(all, await read($, diffs))) await update($, diffs, () => all)
  }
  if (!same(next, await read($, snapshot))) await update($, snapshot, () => next)
}

function startPoll($: Engine): void {
  poller ??= $.clock.every(POLL_MS, () => {
    if (isOpen) void refresh($).catch(ignore)
  })
}

async function openPane($: Engine): Promise<string> {
  const t = T[await read($, lang)]
  const opened = await $.ui.open({ id: PANE, title: t.title, columns: DOCK_COLUMNS, focus: true })
  isOpen = opened.isPlaced
  startPoll($)
  await refresh($)
  return opened.isPlaced ? t.opened : await summary($)
}

/** The pane as text, for a surface that draws no panes. */
async function summary($: Engine): Promise<string> {
  const t = T[await read($, lang)]
  const snap = await read($, snapshot)
  if (!snap.root) return t.noRepo
  if (snap.files.length === 0) return t.clean
  const lines = [`${snap.branch}`]
  for (const f of snap.files) {
    if (isStaged(f)) lines.push(`  ${letterOf(f, 's')} ${f.path} (${t.staged})`)
    if (isUnstaged(f) || f.conflict) lines.push(`  ${letterOf(f, 'w')} ${f.path}`)
  }
  return lines.join('\n')
}

/** Runs a git action, toasts its error, and reads the repository again. */
async function act($: Engine, run: (git: Git) => Promise<{ ok: boolean; err: string; out?: string }>, done?: (out: string) => string): Promise<void> {
  const t = T[await read($, lang)]
  const git = await gitOf($)
  if (!git) return
  const r = await run(git)
  if (!r.ok) await $.ui.toast(t.failed(r.err.split('\n')[0] || '?'))
  else if (done) await $.ui.toast(done(r.out ?? ''))
  await refresh($)
}

async function confirm($: Engine, question: string): Promise<boolean> {
  const t = T[await read($, lang)]
  const answer = await $.ui.ask(question, { options: [t.yes, t.no] }).catch(() => t.no)
  return answer === t.yes
}

async function toggleRow($: Engine, key: string): Promise<void> {
  const v = await read($, view)
  const isOpenRow = v.open.includes(key)
  await update($, view, s => ({ ...s, open: isOpenRow ? s.open.filter(k => k !== key) : [...s.open, key] }))
  if (isOpenRow) return
  const git = await gitOf($)
  const f = (await read($, snapshot)).files.find(x => x.path === keyPath(key))
  if (!git || !f) return
  const raw = await diffOf(git, f, keySide(key))
  await update($, diffs, d => ({ ...d, [key]: raw }))
}

async function doCommit($: Engine): Promise<void> {
  const t = T[await read($, lang)]
  const message = (await read($, view)).message.trim()
  if (!message) return void (await $.ui.toast(t.noMessage))
  const snap = await read($, snapshot)
  const stagedCount = snap.files.filter(isStaged).length
  let all = false
  if (stagedCount === 0) {
    const answer = await $.ui.ask(t.askCommitAll, { options: [t.yesAll, t.no] }).catch(() => t.no)
    if (answer !== t.yesAll) return
    all = true
  }
  await act(
    $,
    async git => {
      const r = await commit(git, message, all)
      if (r.ok) await update($, view, s => ({ ...s, message: '' }))
      return r
    },
    out => t.committed(out),
  )
}

async function hunk($: Engine, key: string, index: number, action: HunkAction): Promise<void> {
  const t = T[await read($, lang)]
  if (action === 'discard' && !(await confirm($, t.askDiscardHunk))) return
  const raw = (await read($, diffs))[key]
  if (raw) await act($, git => applyHunk(git, raw, index, action))
}

async function discardFiles($: Engine, files: readonly FileRow[]): Promise<void> {
  const t = T[await read($, lang)]
  if (files.length === 0) return
  const question =
    files.length > 1 ? t.askDiscardAll(files.length) : isUntracked(files[0]!) ? t.askDelete(files[0]!.path) : t.askDiscard(files[0]!.path)
  if (!(await confirm($, question))) return
  await act($, git => discard(git, files))
}

const STATUS_COLOR: Record<string, 'warning' | 'success' | 'error' | 'suggestion' | 'merged'> = {
  M: 'warning',
  T: 'warning',
  A: 'success',
  U: 'success',
  D: 'error',
  '!': 'error',
  R: 'suggestion',
  C: 'suggestion',
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const l = await osLang($)
    await update($, lang, () => l)
    await $.command.register({ name: COMMAND, description: T[l].command, immediate: true })
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    try {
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

  // A tool that writes files, or the end of a turn, reads the repository again while the pane is open.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (isOpen && WRITERS.has(e.tool)) void refresh($).catch(ignore)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (isOpen) void refresh($).catch(ignore)
    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code } = $.ui.resolve(e)
    const t = T[await read($, lang)]
    const snap = await read($, snapshot)
    const v = await read($, view)
    const raws = await read($, diffs)
    // A reload drops the module's own flags; a drawn pane is an open one.
    if (!isOpen) {
      isOpen = true
      startPoll($)
    }

    if (!snap.isLoaded) return <Text dimColor>{t.loading}</Text>
    if (!snap.root) return <Text dimColor>{t.noRepo}</Text>

    const conflicts = snap.files.filter(f => f.conflict)
    const staged = snap.files.filter(isStaged)
    const unstaged = snap.files.filter(isUnstaged)
    const branch = snap.branch === '(detached)' ? t.detached : snap.branch
    const sync = snap.hasUpstream ? ` ↑${snap.ahead} ↓${snap.behind}` : ''

    const fileRow = (f: FileRow, side: Side) => {
      const key = rowKey(side, f.path)
      const isOpenRow = v.open.includes(key)
      const letter = letterOf(f, side)
      const dir = dirName(f.path)
      const raw = raws[key]
      const parsed = raw !== undefined ? parseDiff(raw) : null
      const counts = parsed ? countLines(parsed.hunks) : null
      return (
        <Box key={`row:${key}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexDirection="row" flexShrink={1}>
              <Button key={`open:${key}`} plain onPress={() => void toggleRow($, key).catch(ignore)}>
                <Text dimColor>{isOpenRow ? '▾ ' : '▸ '}</Text>
                <Text strikethrough={letter === 'D'} wrap="truncate-end">
                  {baseName(f.path)}
                </Text>
                {dir ? <Text dimColor> {dir}</Text> : null}
                {f.orig ? <Text dimColor> ← {baseName(f.orig)}</Text> : null}
              </Button>
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0}>
              {counts && (counts.added > 0 || counts.removed > 0) ? (
                <Text>
                  <Text color="diffAdded">+{counts.added}</Text> <Text color="diffRemoved">-{counts.removed}</Text>
                </Text>
              ) : null}
              {side === 'w' && !f.conflict ? (
                <Button key={`discard:${key}`} plain onPress={() => void discardFiles($, [f]).catch(ignore)}>
                  <Text dimColor>↺</Text>
                </Button>
              ) : null}
              {side === 'w' ? (
                <Button key={`stage:${key}`} plain onPress={() => void act($, git => stage(git, [f.path])).catch(ignore)}>
                  +
                </Button>
              ) : (
                <Button key={`unstage:${key}`} plain onPress={() => void act($, git => unstage(git, pathsOf([f]))).catch(ignore)}>
                  −
                </Button>
              )}
              <Text color={STATUS_COLOR[letter] ?? 'subtle'} weight="bold">
                {letter}
              </Text>
            </Box>
          </Box>
          {isOpenRow ? (
            <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
              {parsed === null ? <Text dimColor>{t.loading}</Text> : null}
              {parsed?.isBinary ? <Text dimColor>{t.binary}</Text> : null}
              {parsed && !parsed.isBinary && parsed.hunks.length === 0 ? <Text dimColor>{t.noDiff}</Text> : null}
              {parsed && !parsed.isBinary && f.conflict ? <Text color="warning">{t.conflictHint}</Text> : null}
              {parsed && !parsed.isBinary
                ? parsed.hunks.map((hk, i) => {
                    const shown = hunksText([hk], 12_000)
                    return (
                      <Box key={`hunk:${key}:${i}`} flexDirection="column" marginTop={i === 0 ? 0 : 1}>
                        <Code source={shown.text} format="diff" path={f.path} />
                        {shown.cut ? <Text dimColor>{t.cut}</Text> : null}
                        {!f.conflict ? (
                          <Box flexDirection="row" gap={2}>
                            {side === 'w' ? (
                              <Button key={`hs:${key}:${i}`} plain onPress={() => void hunk($, key, i, 'stage').catch(ignore)}>
                                <Text color="success">{t.stageHunk}</Text>
                              </Button>
                            ) : (
                              <Button key={`hu:${key}:${i}`} plain onPress={() => void hunk($, key, i, 'unstage').catch(ignore)}>
                                <Text color="warning">{t.unstageHunk}</Text>
                              </Button>
                            )}
                            {side === 'w' && !isUntracked(f) ? (
                              <Button key={`hd:${key}:${i}`} plain onPress={() => void hunk($, key, i, 'discard').catch(ignore)}>
                                <Text dimColor>{t.discardHunk}</Text>
                              </Button>
                            ) : null}
                          </Box>
                        ) : null}
                      </Box>
                    )
                  })
                : null}
            </Box>
          ) : null}
        </Box>
      )
    }

    const section = (id: string, title: string, rows: FileRow[], side: Side, actions: RenderChildren) => {
      if (rows.length === 0) return null
      const isFolded = v.folded.includes(id)
      return (
        <Box key={`sec:${id}`} flexDirection="column" marginTop={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Button
              key={`fold:${id}`}
              plain
              onPress={() => void update($, view, s => ({ ...s, folded: isFolded ? s.folded.filter(x => x !== id) : [...s.folded, id] })).catch(ignore)}
            >
              <Text weight="bold">
                {isFolded ? '▸ ' : '▾ '}
                {title}
              </Text>
              <Text dimColor> {rows.length}</Text>
            </Button>
            {actions}
          </Box>
          {isFolded ? null : rows.map(f => fileRow(f, side))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text>
            <Text color="claude">⎇ </Text>
            <Text weight="bold">{branch}</Text>
            <Text dimColor>{sync}</Text>
          </Text>
          <Button key="refresh" plain hotkey="r" onPress={() => void refresh($).catch(ignore)}>
            {t.refresh}
          </Button>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Input
            key="message"
            rows={2}
            placeholder={t.message}
            value={v.message}
            submitLabel="commit"
            onInput={value => void update($, view, s => ({ ...s, message: value })).catch(ignore)}
            onSubmit={value => {
              void update($, view, s => ({ ...s, message: value }))
                .then(() => doCommit($))
                .catch(ignore)
            }}
          />
          <Box flexDirection="row" gap={2}>
            <Button key="commit" variant="primary" onPress={() => void doCommit($).catch(ignore)}>
              {staged.length > 0 ? t.commit(staged.length) : t.commitAll}
            </Button>
          </Box>
        </Box>
        {snap.files.length === 0 ? (
          <Box marginTop={1}>
            <Text dimColor>{t.clean}</Text>
          </Box>
        ) : null}
        {section('conflicts', t.conflicts, conflicts, 'w', <Text color="error">/conflicts</Text>)}
        {section(
          'staged',
          t.staged,
          staged,
          's',
          <Button key="unstage-all" plain onPress={() => void act($, git => unstage(git, pathsOf(staged))).catch(ignore)}>
            <Text dimColor>{t.unstageAll}</Text>
          </Button>,
        )}
        {section(
          'changes',
          t.changes,
          unstaged,
          'w',
          <Box flexDirection="row" gap={2}>
            <Button key="discard-all" plain onPress={() => void discardFiles($, unstaged).catch(ignore)}>
              <Text dimColor>{t.discardAll}</Text>
            </Button>
            <Button key="stage-all" plain onPress={() => void act($, git => stage(git, unstaged.map(f => f.path))).catch(ignore)}>
              {t.stageAll}
            </Button>
          </Box>,
        )}
      </Box>
    )
  })
}
