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

/** The raw diff of one row. Untracked files diff against nothing. */
export async function diffOf(git: Git, f: FileRow, side: Side): Promise<string> {
  const base = ['diff', '--no-ext-diff', '--no-color', '-M']
  let r: GitResult
  if (side === 's') r = await git([...base, '--cached', '--', f.path])
  else if (isUntracked(f)) r = await git([...base, '--no-index', '--', '/dev/null', f.path], { okCodes: [0, 1] })
  else r = await git([...base, '--', f.path])
  return r.ok ? r.out : ''
}

export const stage = (git: Git, paths: readonly string[]) => git(['add', '-A', '--', ...paths])

/** Takes files out of the index; before the first commit there is no HEAD to restore from. */
export async function unstage(git: Git, paths: readonly string[]): Promise<GitResult> {
  const r = await git(['restore', '--staged', '--', ...paths])
  if (r.ok) return r
  return git(['rm', '--cached', '-r', '-q', '--', ...paths])
}

/** Throws away the working-tree changes: tracked files go back to the index, untracked ones are deleted. */
export async function discard(git: Git, files: readonly FileRow[]): Promise<GitResult> {
  const untracked = files.filter(isUntracked).map(f => f.path)
  const tracked = files.filter(f => !isUntracked(f) && f.work !== '.').map(f => f.path)
  let last: GitResult = { ok: true, code: 0, out: '', err: '' }
  if (tracked.length > 0) last = await git(['restore', '--worktree', '--', ...tracked])
  if (last.ok && untracked.length > 0) last = await git(['clean', '-f', '-q', '--', ...untracked])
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
