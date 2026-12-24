// What the pane's buttons do, as git commands; no engine calls beyond the injected `git`.
import type { FileRow, Side } from '../types'
import type { Git, GitResult } from './git'
import { hunkPatch, parseDiff } from './git'

export const rowKey = (side: Side, path: string): string => `${side}:${path}`
export const keyPath = (key: string): string => key.slice(2)
export const keySide = (key: string): Side => (key[0] === 's' ? 's' : 'w')

export const isStaged = (f: FileRow): boolean => !f.conflict && f.index !== '.'
export const isUnstaged = (f: FileRow): boolean => !f.conflict && f.work !== '.'
export const isUntracked = (f: FileRow): boolean => f.work === '?'

/** The letter a row shows on a side: VS Code's letters, `U` for untracked as there. */
export function letterOf(f: FileRow, side: Side): string {
  if (f.conflict) return '!'
  if (side === 's') return f.index
  return f.work === '?' ? 'U' : f.work
}

/** The paths of some rows, a rename's old one too: git needs both to see the rename. */
export const pathsOf = (files: readonly FileRow[]): string[] => files.flatMap(f => (f.orig && f.index === 'R' ? [f.path, f.orig] : [f.path]))

// Windows takes command lines of up to 32,767 characters.
const MAX_ARGS_CHARS = 20_000

/** Runs `args -- <paths>`, in as many calls as the paths need; stops at the first failure. */
async function onPaths(git: Git, args: readonly string[], paths: readonly string[]): Promise<GitResult> {
  let last: GitResult = { ok: true, code: 0, out: '', err: '' }
  let i = 0
  while (i < paths.length && last.ok) {
    const batch: string[] = []
    for (let size = 0; i < paths.length && (batch.length === 0 || size + paths[i]!.length < MAX_ARGS_CHARS); i++) {
      batch.push(paths[i]!)
      size += paths[i]!.length + 3
    }
    last = await git([...args, '--', ...batch])
  }
  return last
}

/** The raw diff of one row. Untracked files diff against nothing. */
export async function diffOf(git: Git, f: FileRow, side: Side): Promise<string> {
  // No textconv: a hunk goes back to `git apply`, which needs the file's own text.
  const base = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M']
  let r: GitResult
  if (side === 's') r = await git([...base, '--cached', '--', ...pathsOf([f])])
  else if (isUntracked(f)) r = await git([...base, '--no-index', '--', '/dev/null', f.path], { okCodes: [0, 1] })
  else r = await git([...base, '--', f.path])
  return r.ok ? r.out : ''
}

export const stage = (git: Git, paths: readonly string[]) => onPaths(git, ['add', '-A'], paths)

/** Takes files out of the index; before the first commit there is no HEAD to restore from. */
export async function unstage(git: Git, paths: readonly string[]): Promise<GitResult> {
  // Only then: after any other failure, `rm --cached` would stage the deletion of tracked files.
  const head = await git(['rev-parse', '-q', '--verify', 'HEAD'])
  return onPaths(git, head.ok ? ['restore', '--staged'] : ['rm', '--cached', '-r', '-q'], paths)
}

/** Throws away the working-tree changes: tracked files go back to the index, untracked ones are deleted. */
export async function discard(git: Git, files: readonly FileRow[]): Promise<GitResult> {
  const untracked = files.filter(isUntracked).map(f => f.path)
  const tracked = files.filter(f => !isUntracked(f) && f.work !== '.').map(f => f.path)
  let last: GitResult = { ok: true, code: 0, out: '', err: '' }
  if (tracked.length > 0) last = await onPaths(git, ['restore', '--worktree'], tracked)
  if (last.ok && untracked.length > 0) last = await onPaths(git, ['clean', '-f', '-q'], untracked)
  return last
}

export type HunkAction = 'stage' | 'unstage' | 'discard'

/** Applies one hunk of `rawDiff`: to the index (stage), out of it (unstage) or out of the working tree (discard). */
export function applyHunk(git: Git, rawDiff: string, index: number, action: HunkAction): Promise<GitResult> {
  const patch = hunkPatch(parseDiff(rawDiff), index)
  const args = ['apply', '--whitespace=nowarn', '--recount']
  if (action === 'stage') args.push('--cached')
  if (action === 'unstage') args.push('--cached', '-R')
  if (action === 'discard') args.push('-R')
  args.push('-')
  return git(args, { stdin: patch })
}

/** Commits what is staged with `message`; `all` stages every change first. Answers the new commit's one-line summary. */
export async function commit(git: Git, message: string, all: boolean): Promise<GitResult> {
  if (all) {
    const added = await git(['add', '-A'])
    if (!added.ok) return added
  }
  const r = await git(['commit', '-F', '-'], { stdin: message.endsWith('\n') ? message : `${message}\n` })
  if (!r.ok) return r
  const line = await git(['log', '-1', '--format=%h %s'])
  return { ...r, out: line.out.trim() }
}
