// What the stash pane's buttons do, as git commands; no engine calls beyond the injected `git`.
import type { StashFile, StashRow } from '../types'
import type { Git, GitResult } from './git'

const SEP = '\x1f'

/** `On main: label` or `WIP on main: abc123 subject`: the branch and what to show. */
export function parseSubject(subject: string): { branch: string; label: string; isWip: boolean } {
  const m = /^(WIP on|On) ([^:]+): ?(.*)$/.exec(subject)
  if (!m) return { branch: '', label: subject, isWip: false }
  const isWip = m[1] === 'WIP on'
  // A WIP subject is the commit it sat on: `abc123 subject`.
  const label = isWip ? (m[3] ?? '').replace(/^[0-9a-f]{6,40} /, '') : (m[3] ?? '')
  return { branch: m[2] ?? '', label, isWip }
}

/** Parses `git stash list --format=%gd<US>%H<US>%gs<US>%ct<US>%cr`. */
export function parseStashList(raw: string): StashRow[] {
  return raw
    .split('\n')
    .filter(line => line.includes(SEP))
    .map(line => {
      const [ref = '', hash = '', subject = '', ct = '0', relative = ''] = line.split(SEP)
      const { branch, label, isWip } = parseSubject(subject)
      return { ref, hash, branch, label, isWip, time: Number(ct) * 1000, relative: relative.trim() }
    })
}

export async function listStashes(git: Git): Promise<StashRow[]> {
  const r = await git(['stash', 'list', `--format=%gd${SEP}%H${SEP}%gs${SEP}%ct${SEP}%cr`])
  return r.ok ? parseStashList(r.out) : []
}

/** What a stash is called now: `stash@{n}` moves as stashes come and go. Null once it is gone. */
export async function refOf(git: Git, hash: string): Promise<string | null> {
  return (await listStashes(git)).find(s => s.hash === hash)?.ref ?? null
}

/** Whether git stopped on conflicts. File names and the "conflicts in index" refusal do not count. */
export const hasConflicts = (r: GitResult): boolean => !r.ok && /^CONFLICT /m.test(`${r.out}\n${r.err}`)

/** The files a stash holds: tracked ones by `name-status` against its base, untracked ones from its third parent. */
export async function stashFiles(git: Git, hash: string): Promise<StashFile[]> {
  const files: StashFile[] = []
  const tracked = await git(['diff', '--no-ext-diff', '--name-status', '-M', `${hash}^1`, hash])
  if (tracked.ok) {
    for (const line of tracked.out.split('\n')) {
      if (!line.trim()) continue
      const cols = line.split('\t')
      const status = (cols[0] ?? '?')[0] ?? '?'
      const path = cols[cols.length - 1] ?? ''
      const orig = status === 'R' ? cols[1] : undefined
      files.push({ path, ...(orig ? { orig } : {}), status, isUntracked: false })
    }
  }
  const untracked = await git(['ls-tree', '-r', '--name-only', `${hash}^3`], { okCodes: [0, 128] })
  if (untracked.ok && untracked.code === 0) {
    for (const path of untracked.out.split('\n')) if (path.trim()) files.push({ path, status: 'U', isUntracked: true })
  }
  return files
}

// The empty tree, to diff an untracked file of a stash against nothing.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The diff of one file as the stash holds it. */
export async function stashFileDiff(git: Git, hash: string, file: StashFile): Promise<string> {
  const args = file.isUntracked
    ? ['diff', '--no-ext-diff', '--no-color', EMPTY_TREE, `${hash}^3`, '--', file.path]
    : ['diff', '--no-ext-diff', '--no-color', '-M', `${hash}^1`, hash, '--', file.path, ...(file.orig ? [file.orig] : [])]
  const r = await git(args)
  return r.ok ? r.out : ''
}

export type PushOptions = {
  message: string
  /** Paths to stash; all pending changes when empty. */
  paths: readonly string[]
  /** Both paths of each staged rename among them. */
  renamed?: readonly string[]
  includeUntracked: boolean
  keepIndex: boolean
}

export async function push(git: Git, o: PushOptions): Promise<GitResult> {
  const args = ['stash', 'push']
  const renamed = o.paths.length > 0 ? (o.renamed ?? []) : []
  if (renamed.length > 0) {
    // git refuses the old path of a staged rename: out of the index, it is a deletion plus an untracked file, and both go.
    const r = await git(['restore', '--staged', '--', ...renamed])
    if (!r.ok) return r
  }
  if (o.includeUntracked || renamed.length > 0) args.push('--include-untracked')
  if (o.keepIndex) args.push('--keep-index')
  if (o.message.trim()) args.push('-m', o.message.trim())
  if (o.paths.length === 0) return git(args)
  // On stdin: the command line has a length limit on Windows.
  return git([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: o.paths.join('\0') })
}

/** Applies a stash, restoring what was staged as staged; falls back without `--index` when that cannot apply. */
export async function apply(git: Git, ref: string, pop: boolean): Promise<GitResult> {
  const verb = pop ? 'pop' : 'apply'
  const r = await git(['stash', verb, '--index', ref])
  if (r.ok || hasConflicts(r)) return r
  return git(['stash', verb, ref])
}

export const drop = (git: Git, ref: string) => git(['stash', 'drop', ref])

/** A new branch from the stash's base with the stash applied; the stash is dropped when it applies cleanly. */
export const branchFrom = (git: Git, name: string, ref: string) => git(['stash', 'branch', name, ref])
