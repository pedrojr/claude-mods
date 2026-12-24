import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { ConflictFile, Lang, Operation, Snapshot, ViewState } from '../types'
import { baseName, dirName, drawable, gitIn, readStatus, repoRoot } from './git'
import type { Git, GitResult } from './git'
import { osLang, T } from './i18n'
import { around, conflictKind, conflictsOf, parseConflicts, resolveAll, resolveBlock } from './merge'
import type { Choice } from './merge'

const PANE = 'git-conflicts'
const COMMAND = 'conflicts'
const DOCK_COLUMNS = 84
const POLL_MS = 4000
// Lines of plain text drawn around a block.
const CONTEXT = 2
// Files past this size are left to an editor.
const MAX_CHARS = 400_000
const WRITERS = new Set(['Edit', 'Write', 'MultiEdit', 'Bash', 'PowerShell'])

const EMPTY: Snapshot = { isLoaded: false, root: null, op: null, files: [] }

const lang = atom({ plugin: 'git-conflicts', key: 'lang' } as const, 'en' as Lang)
const snapshot = atom({ plugin: 'git-conflicts', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const view = atom({ plugin: 'git-conflicts', key: 'view' } as const, { selected: null, editing: null } as ViewState, { shape: 'view-1' })
const content = atom({ plugin: 'git-conflicts', key: 'content' } as const, null as { path: string; text: string } | null, { shape: 'content-1' })
const dismissed = atom({ plugin: 'git-conflicts', key: 'dismissed' } as const, '')

const ignore = (): void => {}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const filesKey = (files: readonly ConflictFile[]): string => files.map(f => f.path).join('\n')

let poller: { cancel: () => void } | null = null
let isOpen = false
// The read under way, and whether something changed since it started.
let reading: Promise<void> | null = null
let isStale = false

const OPS: readonly [string, Operation][] = [
  ['MERGE_HEAD', 'merge'],
  ['REBASE_HEAD', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
]

async function operationOf(git: Git): Promise<Operation | null> {
  for (const [ref, op] of OPS) {
    const r = await git(['rev-parse', '-q', '--verify', ref], { okCodes: [0, 1] })
    if (r.code === 0 && r.out.trim()) return op
  }
  return null
}

async function gitOf($: Engine): Promise<Git | null> {
  const root = (await read($, snapshot)).root ?? (await repoRoot(gitIn($, await $.session.cwd())))
  return root ? gitIn($, root) : null
}

/** The selected file, or the first one in conflict. */
function selectedOf(snap: Snapshot, v: ViewState): ConflictFile | null {
  return snap.files.find(f => f.path === v.selected) ?? snap.files[0] ?? null
}

async function readContent($: Engine, root: string, path: string): Promise<void> {
  const text = await $.fs.read(`${root}/${path}`).catch(() => '')
  const next = { path, text }
  if (!same(next, await read($, content))) await update($, content, () => next)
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
    next.files = (status?.files ?? []).filter(f => f.conflict).map(f => ({ path: f.path, xy: f.index + f.work }))
    // Closed and with no conflict, nothing shows the operation: skip its git calls.
    if (isOpen || next.files.length > 0) next.op = await operationOf(git)
    // These conflicts are over: hiding the line above the prompt does not carry to the next ones.
    if (status && next.files.length === 0 && (await read($, dismissed)) !== '') await update($, dismissed, () => '')
    if (isOpen) {
      const file = selectedOf(next, await read($, view))
      if (file) await readContent($, root, file.path)
    }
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
  return snap.files.length === 0 ? t.none : snap.files.map(f => `${f.xy} ${f.path}`).join('\n')
}

async function act($: Engine, run: (git: Git) => Promise<GitResult>, done: string): Promise<boolean> {
  const t = T[await read($, lang)]
  const git = await gitOf($)
  if (!git) return false
  const r = await run(git)
  await $.ui.toast(r.ok ? done : t.failed((r.err || r.out).split('\n').find(Boolean) ?? '?'))
  await refresh($)
  return r.ok
}

/** Writes a choice for one block (or all of them) into the file. */
async function choose($: Engine, path: string, index: number | 'all', choice: Choice): Promise<void> {
  const root = (await read($, snapshot)).root
  if (!root) return
  const full = `${root}/${path}`
  const text = await $.fs.read(full)
  const t = T[await read($, lang)]
  // The choice was made on the text drawn: on any other, block `index` may be a different one.
  const drawn = await read($, content)
  if (drawn?.path === path && drawn.text !== text) {
    await readContent($, root, path)
    return void (await $.ui.toast(t.changed))
  }
  // Read as UTF-8 with losses, written back it would lose those bytes for good.
  if (text.includes('\uFFFD')) return void (await $.ui.toast(t.notUtf8))
  const written = index === 'all' ? resolveAll(text, choice as Exclude<Choice, { text: string }>) : resolveBlock(text, index, choice)
  await $.fs.write(full, written)
  await update($, view, s => ({ ...s, editing: null }))
  await readContent($, root, path)
}

/** `git add` takes a file with its markers in it: ask before that. */
async function markResolved($: Engine, path: string): Promise<void> {
  const t = T[await read($, lang)]
  const root = (await read($, snapshot)).root
  const text = root ? await $.fs.read(`${root}/${path}`).catch(() => '') : ''
  const left = conflictsOf(parseConflicts(text)).length
  if (left > 0) {
    const answer = await $.ui.ask(t.askMark(path, left), { options: [t.yesMark, t.no] }).catch(() => t.no)
    if (answer !== t.yesMark) return
  }
  await act($, git => git(['add', '--', path]), t.resolved(path))
}

async function select($: Engine, path: string): Promise<void> {
  await update($, view, s => ({ ...s, selected: path, editing: null }))
  const root = (await read($, snapshot)).root
  if (root) await readContent($, root, path)
}

async function finish($: Engine, verb: 'continue' | 'abort'): Promise<void> {
  const t = T[await read($, lang)]
  const op = (await read($, snapshot)).op
  if (!op) return
  const name = t.op[op] ?? op
  if (verb === 'abort') {
    const answer = await $.ui.ask(t.askAbort(name), { options: [t.yesAbort, t.no] }).catch(() => t.no)
    if (answer !== t.yesAbort) return
  }
  await act($, git => git([op, `--${verb}`]), verb === 'abort' ? t.aborted(name) : t.continued(name))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const l = await osLang($)
    await update($, lang, () => l)
    await $.command.register({ name: COMMAND, description: T[l].command, immediate: true })
    const result = await next(e)
    void refresh($).catch(ignore)
    return result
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

  // A command or edit may start or end a conflict: read again, so the chip above the prompt follows.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if (WRITERS.has(e.tool)) void refresh($).catch(ignore)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    void refresh($).catch(ignore)
    return result
  })

  // While files are in conflict and the pane is closed, a chip above the prompt opens it.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const snap = await read($, snapshot)
    if (isOpen || snap.files.length === 0 || (await read($, dismissed)) === filesKey(snap.files)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const t = T[await read($, lang)]
    const below = await next(e)
    return (
      <Box flexDirection="column">
        {below}
        <Box flexDirection="row" gap={1}>
          <Text color="error">⚠</Text>
          <Text>{t.chip(snap.files.length)}</Text>
          <Button key="open-conflicts" label={t.resolve} variant="primary" onPress={() => void openPane($).catch(ignore)} />
          <Button key="hide-conflicts" plain onPress={() => void update($, dismissed, () => filesKey(snap.files)).catch(ignore)}>
            <Text dimColor>{t.hide}</Text>
          </Button>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Code } = $.ui.resolve(e)
    const t = T[await read($, lang)]
    const snap = await read($, snapshot)
    const v = await read($, view)
    const file = await read($, content)
    if (!isOpen) {
      isOpen = true
      startPoll($)
    }

    if (!snap.isLoaded) return <Text dimColor>{t.loading}</Text>
    if (!snap.root) return <Text dimColor>{t.noRepo}</Text>

    const opName = snap.op ? (t.op[snap.op] ?? snap.op) : null
    const header = (
      <Box flexDirection="row" justifyContent="space-between">
        <Text weight="bold">
          {opName ? (snap.files.length > 0 ? t.inProgress(opName, snap.files.length) : t.allResolved(opName)) : snap.files.length > 0 ? t.chip(snap.files.length) : t.none}
        </Text>
        {opName ? (
          <Box flexDirection="row" gap={2}>
            {snap.files.length === 0 ? (
              <Button key="continue" variant="primary" onPress={() => void finish($, 'continue').catch(ignore)}>
                {t.continue(opName)}
              </Button>
            ) : null}
            <Button key="abort" plain onPress={() => void finish($, 'abort').catch(ignore)}>
              <Text color="error">{t.abort}</Text>
            </Button>
          </Box>
        ) : null}
      </Box>
    )

    const selected = selectedOf(snap, v)
    if (!selected) return <Box flexDirection="column">{header}</Box>

    const fileList = (
      <Box flexDirection="column" marginTop={1}>
        {snap.files.map(f => {
          const isOn = f.path === selected.path
          return (
            <Button key={`file:${f.path}`} plain onPress={() => void select($, f.path).catch(ignore)}>
              <Text color={isOn ? 'claude' : 'subtle'}>{isOn ? '▶ ' : '  '}</Text>
              <Text weight={isOn ? 'bold' : 'regular'}>{baseName(f.path)}</Text>
              {dirName(f.path) ? <Text dimColor> {dirName(f.path)}</Text> : null}
              <Text color="error"> {f.xy}</Text>
            </Button>
          )
        })}
      </Box>
    )

    const kind = conflictKind(selected.xy)
    const fileActions = (
      <Box flexDirection="row" gap={2} marginTop={1} flexWrap="wrap">
        <Button key="all-ours" plain onPress={() => void act($, git => git(['checkout', '--ours', '--', selected.path]), selected.path).then(() => select($, selected.path)).catch(ignore)}>
          <Text color="success">{t.allOurs}</Text>
        </Button>
        <Button key="all-theirs" plain onPress={() => void act($, git => git(['checkout', '--theirs', '--', selected.path]), selected.path).then(() => select($, selected.path)).catch(ignore)}>
          <Text color="suggestion">{t.allTheirs}</Text>
        </Button>
        <Button key="mark" plain onPress={() => void markResolved($, selected.path).catch(ignore)}>
          {t.markResolved}
        </Button>
      </Box>
    )

    // A file one side deleted has no markers: keep it or delete it.
    if (kind === 'deleted-by-them' || kind === 'deleted-by-us' || kind === 'both-deleted') {
      return (
        <Box flexDirection="column">
          {header}
          {fileList}
          <Box flexDirection="column" marginTop={1}>
            <Text color="warning">{kind === 'deleted-by-them' ? t.deletedByThem : kind === 'deleted-by-us' ? t.deletedByUs : t.bothDeleted}</Text>
            <Box flexDirection="row" gap={2}>
              {kind !== 'both-deleted' ? (
                <Button key="keep" plain onPress={() => void act($, git => git(['add', '--', selected.path]), t.resolved(selected.path)).catch(ignore)}>
                  <Text color="success">{t.keepFile}</Text>
                </Button>
              ) : null}
              <Button key="delete" plain onPress={() => void act($, git => git(['rm', '-q', '--', selected.path]), t.resolved(selected.path)).catch(ignore)}>
                <Text color="error">{t.deleteFile}</Text>
              </Button>
            </Box>
          </Box>
        </Box>
      )
    }

    const text = file?.path === selected.path ? file.text : null
    if (text === null) {
      return (
        <Box flexDirection="column">
          {header}
          {fileList}
          <Text dimColor>{t.loading}</Text>
        </Box>
      )
    }
    if (text.length > MAX_CHARS) {
      return (
        <Box flexDirection="column">
          {header}
          {fileList}
          {fileActions}
          <Text color="warning">{t.tooBig}</Text>
        </Box>
      )
    }

    const parsed = parseConflicts(text)
    const blocks = conflictsOf(parsed)

    const side = (title: string, label: string, color: 'success' | 'suggestion' | 'subtle', lines: string[], start?: number) => (
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} marginTop={1}>
        <Text color={color} weight="bold">
          {title}
          {label ? <Text dimColor> · {label}</Text> : null}
        </Text>
        {lines.length === 0 ? <Text dimColor>∅</Text> : <Code source={drawable(lines.join('\n'))} path={selected.path} {...(start !== undefined ? { startLine: start } : {})} />}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        {fileList}
        {fileActions}
        {blocks.length === 0 ? (
          <Box marginTop={1}>
            <Text color="success">{t.noMarkers}</Text>
          </Box>
        ) : null}
        {blocks.map((b, i) => {
          const ctx = around(parsed, i, CONTEXT)
          const editKey = `${selected.path}#${i}`
          const isEditing = v.editing === editKey
          return (
            <Box key={`block:${editKey}:${b.line}`} flexDirection="column" marginTop={1}>
              <Text weight="bold" color="warning">
                {t.block(i + 1, blocks.length, b.line)}
              </Text>
              {ctx.before.length > 0 ? <Code source={drawable(ctx.before.join('\n'))} path={selected.path} startLine={b.line - ctx.before.length} /> : null}
              {side(t.current, b.oursLabel, 'success', b.ours, b.line + 1)}
              {b.base ? side(t.base, '', 'subtle', b.base) : null}
              {side(t.incoming, b.theirsLabel, 'suggestion', b.theirs)}
              {ctx.after.length > 0 ? <Code source={drawable(ctx.after.join('\n'))} path={selected.path} /> : null}
              {isEditing ? (
                <Box flexDirection="column" marginTop={1}>
                  <Text dimColor>{t.editHint}</Text>
                  <Input
                    key={`edit:${editKey}`}
                    rows={Math.min(14, Math.max(4, b.ours.length + b.theirs.length + 1))}
                    value={[...b.ours, ...b.theirs].join('\n')}
                    submitLabel="write"
                    autoFocus
                    onSubmit={value => void choose($, selected.path, i, { text: value }).catch(ignore)}
                  />
                  <Button key={`cancel:${editKey}`} plain onPress={() => void update($, view, s => ({ ...s, editing: null })).catch(ignore)}>
                    <Text dimColor>{t.cancelEdit}</Text>
                  </Button>
                </Box>
              ) : (
                <Box flexDirection="row" gap={2} marginTop={1} flexWrap="wrap">
                  <Button key={`ours:${editKey}`} plain onPress={() => void choose($, selected.path, i, 'ours').catch(ignore)}>
                    <Text color="success">{t.takeOurs}</Text>
                  </Button>
                  <Button key={`theirs:${editKey}`} plain onPress={() => void choose($, selected.path, i, 'theirs').catch(ignore)}>
                    <Text color="suggestion">{t.takeTheirs}</Text>
                  </Button>
                  <Button key={`both:${editKey}`} plain onPress={() => void choose($, selected.path, i, 'both').catch(ignore)}>
                    {t.takeBoth}
                  </Button>
                  <Button key={`both-rev:${editKey}`} plain onPress={() => void choose($, selected.path, i, 'both-theirs-first').catch(ignore)}>
                    <Text dimColor>{t.takeBothRev}</Text>
                  </Button>
                  {b.base ? (
                    <Button key={`base:${editKey}`} plain onPress={() => void choose($, selected.path, i, 'base').catch(ignore)}>
                      <Text dimColor>{t.takeBase}</Text>
                    </Button>
                  ) : null}
                  <Button key={`edit:${editKey}`} plain onPress={() => void update($, view, s => ({ ...s, editing: editKey })).catch(ignore)}>
                    {t.edit}
                  </Button>
                </Box>
              )}
            </Box>
          )
        })}
        {blocks.length > 1 ? (
          <Box flexDirection="row" gap={2} marginTop={1}>
            <Button key="every-ours" plain onPress={() => void choose($, selected.path, 'all', 'ours').catch(ignore)}>
              <Text color="success">{`${t.takeOurs} ×${blocks.length}`}</Text>
            </Button>
            <Button key="every-theirs" plain onPress={() => void choose($, selected.path, 'all', 'theirs').catch(ignore)}>
              <Text color="suggestion">{`${t.takeTheirs} ×${blocks.length}`}</Text>
            </Button>
          </Box>
        ) : null}
      </Box>
    )
  })
}
