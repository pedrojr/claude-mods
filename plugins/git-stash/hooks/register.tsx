import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Lang, PendingFile, Snapshot, StashFile, StashRow, ViewState } from '../types'
import { baseName, dirName, gitIn, hunksText, parseDiff, readStatus, repoRoot } from './git'
import type { Git, GitResult } from './git'
import { osLang, T } from './i18n'
import { apply, branchFrom, drop, hasConflicts, listStashes, push, refOf, stashFileDiff, stashFiles } from './stash'

const PANE = 'git-stash'
const COMMAND = 'stash'
const DOCK_COLUMNS = 72
const POLL_MS = 5000
const WRITERS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'])

const EMPTY: Snapshot = { isLoaded: false, root: null, pending: [], stashes: [] }
const VIEW: ViewState = { picked: null, label: '', keepIndex: false, open: [], openFiles: [] }

const lang = atom({ plugin: 'git-stash', key: 'lang' } as const, 'en' as Lang)
const snapshot = atom({ plugin: 'git-stash', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const view = atom({ plugin: 'git-stash', key: 'view' } as const, VIEW, { shape: 'view-1' })
const files = atom({ plugin: 'git-stash', key: 'files' } as const, {} as Record<string, StashFile[]>, { shape: 'files-1' })
const diffs = atom({ plugin: 'git-stash', key: 'diffs' } as const, {} as Record<string, string>, { shape: 'diffs-1' })

const ignore = (): void => {}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

let poller: { cancel: () => void } | null = null
let isOpen = false
// The read under way, and whether something changed since it started.
let reading: Promise<void> | null = null
let isStale = false

async function gitOf($: Engine): Promise<Git | null> {
  const root = (await read($, snapshot)).root ?? (await repoRoot(gitIn($, await $.session.cwd())))
  return root ? gitIn($, root) : null
}

/** The letter VS Code shows for a pending file. */
function letterOf(index: string, work: string): string {
  if (work === '?') return 'U'
  return work !== '.' ? work : index
}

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
  const root = await repoRoot(gitIn($, await $.session.cwd()))
  const next: Snapshot = { ...EMPTY, isLoaded: true, root }
  if (root) {
    const git = gitIn($, root)
    const status = await readStatus(git)
    next.pending = (status?.files ?? [])
      .filter(f => !f.conflict)
      .map((f): PendingFile => ({ path: f.path, ...(f.orig && f.index === 'R' ? { orig: f.orig } : {}), letter: letterOf(f.index, f.work), isUntracked: f.work === '?' }))
    next.stashes = await listStashes(git)
    // Forget picks and open rows that no longer exist.
    const v = await read($, view)
    const hashes = new Set(next.stashes.map(s => s.hash))
    const paths = new Set(next.pending.map(p => p.path))
    const cleaned = (s: ViewState): ViewState => ({
      ...s,
      picked: s.picked === null ? null : s.picked.filter(p => paths.has(p)),
      open: s.open.filter(h => hashes.has(h)),
      openFiles: s.openFiles.filter(k => hashes.has(k.slice(0, k.indexOf(':')))),
    })
    if (!same(cleaned(v), v)) await update($, view, cleaned)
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
  if (opened.isPlaced) return t.opened
  const snap = await read($, snapshot)
  if (!snap.root) return t.noRepo
  return snap.stashes.length === 0 ? t.none : snap.stashes.map(s => `${s.ref}  ${s.label}  (${s.branch}, ${s.relative})`).join('\n')
}

/** Runs a git action, toasts what came of it, and reads the repository again. */
async function act($: Engine, run: (git: Git) => Promise<GitResult>, done: string): Promise<boolean> {
  const t = T[await read($, lang)]
  const git = await gitOf($)
  if (!git) return false
  const r = await run(git)
  if (hasConflicts(r)) await $.ui.toast(t.conflicts)
  else if (!r.ok) await $.ui.toast(t.failed(r.err.split('\n').find(Boolean) ?? '?'))
  else await $.ui.toast(done)
  await refresh($)
  return r.ok
}

async function doPush($: Engine): Promise<void> {
  const t = T[await read($, lang)]
  const snap = await read($, snapshot)
  const v = await read($, view)
  const picked = v.picked === null ? snap.pending.map(p => p.path) : v.picked
  if (picked.length === 0) return void (await $.ui.toast(t.pickSome))
  const isAll = picked.length === snap.pending.length
  const includeUntracked = snap.pending.some(p => p.isUntracked && picked.includes(p.path))
  // A rename goes with its old path, or the deletion of that one stays behind.
  const renamed = snap.pending.filter(p => p.orig && picked.includes(p.path)).flatMap(p => [p.path, p.orig!])
  const paths = [...new Set([...picked, ...renamed])]
  const label = v.label.trim()
  const ok = await act(
    $,
    git => push(git, { message: label, paths: isAll ? [] : paths, renamed, includeUntracked, keepIndex: v.keepIndex }),
    t.pushed(label || picked.map(baseName).join(', ')),
  )
  if (ok) await update($, view, s => ({ ...s, picked: null, label: '' }))
}

/** Runs an action on a stash by the name it has now, not the one it had when drawn. */
async function onStash($: Engine, s: StashRow, run: (git: Git, ref: string) => Promise<GitResult>, done: (ref: string) => string): Promise<void> {
  const t = T[await read($, lang)]
  const git = await gitOf($)
  if (!git) return
  const ref = await refOf(git, s.hash)
  if (!ref) {
    await $.ui.toast(t.gone(s.label || s.ref))
    return refresh($)
  }
  await act($, g => run(g, ref), done(ref))
}

async function doDrop($: Engine, s: StashRow): Promise<void> {
  const t = T[await read($, lang)]
  const answer = await $.ui.ask(t.askDrop(s.label || s.ref), { options: [t.yes, t.no] }).catch(() => t.no)
  if (answer !== t.yes) return
  await onStash($, s, drop, t.dropped)
}

async function doApply($: Engine, s: StashRow, pop: boolean): Promise<void> {
  const t = T[await read($, lang)]
  // Applying over pending edits to the same files ends in conflicts: ask first.
  const snap = await read($, snapshot)
  let held = (await read($, files))[s.hash]
  if (!held) {
    const git = await gitOf($)
    held = git ? await stashFiles(git, s.hash) : []
  }
  const overlap = held.some(f => snap.pending.some(p => p.path === f.path))
  if (overlap) {
    const answer = await $.ui.ask(t.askPop, { options: [t.go, t.no] }).catch(() => t.no)
    if (answer !== t.go) return
  }
  await onStash($, s, (git, ref) => apply(git, ref, pop), pop ? t.popped : t.applied)
}

async function toggleStash($: Engine, hash: string): Promise<void> {
  const v = await read($, view)
  const isOpenRow = v.open.includes(hash)
  await update($, view, s => ({ ...s, open: isOpenRow ? s.open.filter(h => h !== hash) : [...s.open, hash] }))
  if (isOpenRow || (await read($, files))[hash]) return
  const git = await gitOf($)
  if (!git) return
  const list = await stashFiles(git, hash)
  await update($, files, f => ({ ...f, [hash]: list }))
}

async function toggleFile($: Engine, hash: string, path: string): Promise<void> {
  const key = `${hash}:${path}`
  const v = await read($, view)
  const isOpenRow = v.openFiles.includes(key)
  await update($, view, s => ({ ...s, openFiles: isOpenRow ? s.openFiles.filter(k => k !== key) : [...s.openFiles, key] }))
  if (isOpenRow || (await read($, diffs))[key] !== undefined) return
  const git = await gitOf($)
  const file = ((await read($, files))[hash] ?? []).find(f => f.path === path)
  if (!git || !file) return
  const raw = await stashFileDiff(git, hash, file)
  await update($, diffs, d => ({ ...d, [key]: raw }))
}

const LETTER_COLOR: Record<string, 'warning' | 'success' | 'error' | 'suggestion'> = { M: 'warning', A: 'success', U: 'success', D: 'error', R: 'suggestion' }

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
    const held = await read($, files)
    const raws = await read($, diffs)
    if (!isOpen) {
      isOpen = true
      startPoll($)
    }

    if (!snap.isLoaded) return <Text dimColor>{t.loading}</Text>
    if (!snap.root) return <Text dimColor>{t.noRepo}</Text>

    const picked = v.picked === null ? snap.pending.map(p => p.path) : v.picked
    const box = (state: boolean | 'some') => (state === 'some' ? '▣' : state ? '☑' : '☐')
    const allState = picked.length === 0 ? false : picked.length === snap.pending.length ? true : 'some'
    const setPicked = (fn: (list: string[]) => string[]) => void update($, view, s => ({ ...s, picked: fn(s.picked ?? snap.pending.map(p => p.path)) })).catch(ignore)

    const pendingRow = (p: PendingFile) => {
      const isOn = picked.includes(p.path)
      const dir = dirName(p.path)
      return (
        <Box key={`p:${p.path}`} flexDirection="row" justifyContent="space-between">
          <Button key={`pick:${p.path}`} plain dimColor={!isOn} onPress={() => setPicked(list => (isOn ? list.filter(x => x !== p.path) : [...list, p.path]))}>
            {`${box(isOn)} `}
            <Text wrap="truncate-end">{baseName(p.path)}</Text>
            {dir ? <Text dimColor> {dir}</Text> : null}
          </Button>
          <Text color={LETTER_COLOR[p.letter] ?? 'subtle'} weight="bold">
            {p.letter}
          </Text>
        </Box>
      )
    }

    const stashRow = (s: StashRow) => {
      const isOpenRow = v.open.includes(s.hash)
      const list = held[s.hash]
      return (
        <Box key={`s:${s.hash}`} flexDirection="column" marginTop={1}>
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexShrink={1}>
              <Button key={`open:${s.hash}`} plain onPress={() => void toggleStash($, s.hash).catch(ignore)}>
                <Text dimColor>{isOpenRow ? '▾ ' : '▸ '}</Text>
                <Text weight="bold" wrap="truncate-end">
                  {s.label || s.ref}
                </Text>
              </Button>
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0}>
              <Button key={`apply:${s.hash}`} plain onPress={() => void doApply($, s, false).catch(ignore)}>
                <Text color="success">{t.apply}</Text>
              </Button>
              <Button key={`pop:${s.hash}`} plain onPress={() => void doApply($, s, true).catch(ignore)}>
                <Text color="warning">{t.pop}</Text>
              </Button>
              <Button key={`drop:${s.hash}`} plain onPress={() => void doDrop($, s).catch(ignore)}>
                {t.drop}
              </Button>
            </Box>
          </Box>
          <Box paddingLeft={2}>
            <Text dimColor wrap="truncate-end">
              {s.ref} · ⎇ {s.branch} · {s.relative}
              {list ? ` · ${t.files(list.length)}` : ''}
            </Text>
          </Box>
          {isOpenRow ? (
            <Box flexDirection="column" paddingLeft={2}>
              {!list ? <Text dimColor>{t.loading}</Text> : null}
              {(list ?? []).map(f => {
                const key = `${s.hash}:${f.path}`
                const isFileOpen = v.openFiles.includes(key)
                const raw = raws[key]
                const parsed = raw !== undefined ? parseDiff(raw) : null
                const shown = parsed ? hunksText(parsed.hunks, 20_000) : null
                return (
                  <Box key={`f:${key}`} flexDirection="column">
                    <Box flexDirection="row" justifyContent="space-between">
                      <Button key={`file:${key}`} plain onPress={() => void toggleFile($, s.hash, f.path).catch(ignore)}>
                        <Text dimColor>{isFileOpen ? '▾ ' : '▸ '}</Text>
                        {baseName(f.path)}
                        {dirName(f.path) ? <Text dimColor> {dirName(f.path)}</Text> : null}
                      </Button>
                      <Text color={LETTER_COLOR[f.status] ?? 'subtle'} weight="bold">
                        {f.status}
                      </Text>
                    </Box>
                    {isFileOpen ? (
                      <Box flexDirection="column" paddingLeft={2} marginBottom={1}>
                        {!shown ? <Text dimColor>{t.loading}</Text> : null}
                        {shown && shown.text === '' ? <Text dimColor>{t.noDiff}</Text> : null}
                        {shown && shown.text !== '' ? <Code source={shown.text} format="diff" path={f.path} /> : null}
                        {shown?.cut ? <Text dimColor>{t.cut}</Text> : null}
                      </Box>
                    ) : null}
                  </Box>
                )
              })}
              <Box marginTop={1}>
                <Input
                  key={`branch:${s.hash}`}
                  label={`${t.branch} `}
                  placeholder={t.branchName}
                  submitLabel="create"
                  onSubmit={name => {
                    const clean = name.trim()
                    if (clean) void onStash($, s, (git, ref) => branchFrom(git, clean, ref), () => t.branched(clean)).catch(ignore)
                  }}
                />
              </Box>
            </Box>
          ) : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Text weight="bold">{t.newStash}</Text>
        {snap.pending.length === 0 ? (
          <Text dimColor>{t.nothingPending}</Text>
        ) : (
          <Box flexDirection="column">
            <Input
              key="label"
              placeholder={t.label}
              value={v.label}
              submitLabel="stash"
              onInput={value => void update($, view, s => ({ ...s, label: value })).catch(ignore)}
              onSubmit={value => {
                void update($, view, s => ({ ...s, label: value }))
                  .then(() => doPush($))
                  .catch(ignore)
              }}
            />
            <Box flexDirection="row" justifyContent="space-between" marginTop={1}>
              <Button key="pick-all" plain onPress={() => setPicked(() => (allState === true ? [] : snap.pending.map(p => p.path)))}>
                {`${box(allState)} ${t.pickAll(picked.length, snap.pending.length)}`}
              </Button>
              <Button key="keep-index" plain dimColor={!v.keepIndex} onPress={() => void update($, view, s => ({ ...s, keepIndex: !s.keepIndex })).catch(ignore)}>
                {`${box(v.keepIndex)} ${t.keepIndex}`}
              </Button>
            </Box>
            {snap.pending.map(pendingRow)}
            <Box marginTop={1}>
              <Button key="push" variant="primary" onPress={() => void doPush($).catch(ignore)}>
                {t.push(picked.length)}
              </Button>
            </Box>
          </Box>
        )}
        <Box marginTop={1}>
          <Text weight="bold">
            {t.stashes} <Text dimColor>{snap.stashes.length}</Text>
          </Text>
        </Box>
        {snap.stashes.length === 0 ? <Text dimColor>{t.none}</Text> : snap.stashes.map(stashRow)}
      </Box>
    )
  })
}
