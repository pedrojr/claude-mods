// Log, blame and line history: the git commands and parsers behind the history pane.
import type { BlameChunk, Commit, CommitFile } from '../types'
import type { Git } from './git'

const US = '\x1f'
const RS = '\x1e'
// hash, short hash, author, author time, relative time, subject, refs
const FORMAT = `${RS}%H${US}%h${US}%an${US}%at${US}%ar${US}%s${US}%D${US}`

/** Parses `git log [--graph] --format=<FORMAT>`: the graph glyphs before each commit are kept. */
export function parseLog(raw: string): Commit[] {
  const commits: Commit[] = []
  for (const line of raw.split('\n')) {
    const at = line.indexOf(RS)
    if (at < 0) {
      // A graph-only line (`| \`) between commits: kept with the commit above.
      const last = commits[commits.length - 1]
      if (last && line.trim()) last.graphAfter.push(line.replace(/\s+$/, ''))
      continue
    }
    const graph = line.slice(0, at).replace(/\s+$/, '')
    const [hash = '', short = '', author = '', at2 = '0', relative = '', subject = '', refs = ''] = line.slice(at + 1).split(US)
    commits.push({ hash, short, author, time: Number(at2) * 1000, relative, subject, refs: refs.trim(), graph, graphAfter: [] })
  }
  return commits
}

export type LogQuery = { path: string | null; limit: number; graph: boolean }

export async function readLog(git: Git, q: LogQuery): Promise<Commit[]> {
  const args = ['log', `--format=${FORMAT}`, `-n`, String(q.limit), '--date-order']
  if (q.graph && !q.path) args.push('--graph', '--exclude=refs/stash', '--all')
  if (q.path) args.push('--follow', '--', q.path)
  const r = await git(args)
  return r.ok ? parseLog(r.out) : []
}

/** Parses `git blame --line-porcelain` into runs of lines from one commit. */
export function parseBlame(raw: string): BlameChunk[] {
  const chunks: BlameChunk[] = []
  const meta = new Map<string, { author: string; time: number; summary: string }>()
  const lines = raw.split('\n')
  let i = 0
  while (i < lines.length) {
    const head = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(lines[i] ?? '')
    if (!head) {
      i++
      continue
    }
    const hash = head[1]!
    const lineNo = Number(head[3])
    const info = { ...(meta.get(hash) ?? { author: '', time: 0, summary: '' }) }
    i++
    let text = ''
    for (; i < lines.length; i++) {
      const l = lines[i]!
      if (l.startsWith('\t')) {
        text = l.slice(1).replace(/\r$/, '')
        i++
        break
      }
      if (l.startsWith('author ')) info.author = l.slice(7)
      else if (l.startsWith('author-time ')) info.time = Number(l.slice(12)) * 1000
      else if (l.startsWith('summary ')) info.summary = l.slice(8)
    }
    meta.set(hash, info)
    const last = chunks[chunks.length - 1]
    if (last && last.hash === hash && last.start + last.lines.length === lineNo) last.lines.push(text)
    else chunks.push({ hash, short: hash.slice(0, 7), author: info.author, time: info.time, summary: info.summary, start: lineNo, lines: [text] })
  }
  return chunks
}

export async function readBlame(git: Git, path: string, from: number, to: number): Promise<BlameChunk[]> {
  const r = await git(['blame', '--line-porcelain', '-w', '-L', `${from},${to}`, '--', path])
  return r.ok ? parseBlame(r.out) : []
}

/** The full message and the files a commit changed. */
export async function readCommit(git: Git, hash: string): Promise<{ body: string; files: CommitFile[] }> {
  const body = await git(['show', '-s', '--format=%B', hash])
  const names = await git(['show', '--format=', '--name-status', '-M', '--first-parent', hash])
  const files: CommitFile[] = []
  for (const line of names.out.split('\n')) {
    if (!line.trim()) continue
    const cols = line.split('\t')
    files.push({ status: (cols[0] ?? '?')[0] ?? '?', path: cols[cols.length - 1] ?? '', ...(cols.length > 2 ? { orig: cols[1] } : {}) })
  }
  return { body: body.out.trim(), files }
}

/** One file's diff in a commit, against its first parent (the root commit against nothing). */
export async function commitFileDiff(git: Git, hash: string, path: string, orig?: string): Promise<string> {
  const r = await git(['show', '--format=', '--no-ext-diff', '--no-color', '-M', '--first-parent', hash, '--', path, ...(orig ? [orig] : [])])
  return r.ok ? r.out : ''
}

/** `git log -L` for a range of lines: each commit with the diff of just those lines, or git's own words on why not. */
export async function readLineLog(git: Git, path: string, from: number, to: number, limit: number): Promise<{ rows: { commit: Commit; diff: string }[]; error: string }> {
  const r = await git(['log', `--format=${FORMAT}`, '-n', String(limit), `-L${from},${to}:${path}`])
  if (!r.ok) return { rows: [], error: (r.err.split('\n').find(Boolean) ?? '').replace(/^fatal: /, '') }
  const out: { commit: Commit; diff: string }[] = []
  for (const piece of r.out.split(RS).slice(1)) {
    const nl = piece.indexOf('\n')
    const head = nl < 0 ? piece : piece.slice(0, nl)
    const commit = parseLog(RS + head)[0]
    if (commit) out.push({ commit, diff: nl < 0 ? '' : piece.slice(nl + 1).trim() })
  }
  return { rows: out, error: '' }
}

/** `10-40`, `10,40`, `10` (one line) or `10+5` (five lines from 10); null when it is none of these. */
export function parseRange(text: string): { from: number; to: number } | null {
  const t = text.trim()
  let m = /^(\d+)\s*[-,:]\s*(\d+)$/.exec(t)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    return a > 0 && b > 0 ? { from: Math.min(a, b), to: Math.max(a, b) } : null
  }
  m = /^(\d+)\s*\+\s*(\d+)$/.exec(t)
  if (m) return Number(m[1]) > 0 ? { from: Number(m[1]), to: Number(m[1]) + Math.max(0, Number(m[2]) - 1) } : null
  m = /^(\d+)$/.exec(t)
  if (m && Number(m[1]) > 0) return { from: Number(m[1]), to: Number(m[1]) }
  return null
}

/** A path as git names it in the repository, from an absolute or relative one; null when outside it. */
export function repoPath(root: string, cwd: string, path: string): string | null {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const r = norm(root)
  let p = norm(path)
  const isAbs = /^[a-zA-Z]:\//.test(p) || p.startsWith('/')
  if (!isAbs) p = `${norm(cwd)}/${p}`
  // Collapse `./` and `../`.
  const parts: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '.' || seg === '') {
      if (parts.length === 0) parts.push(seg)
      continue
    }
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  p = parts.join('/')
  const isWin = /^[a-zA-Z]:/.test(r)
  const a = isWin ? p.toLowerCase() : p
  const b = isWin ? r.toLowerCase() : r
  if (a === b) return null
  if (!a.startsWith(`${b}/`)) return null
  return p.slice(r.length + 1)
}

/** How old a time is, in words: `3 days`, `2 months`. */
export function ageText(ms: number, now: number, lang: 'en' | 'pt'): string {
  const s = Math.max(0, (now - ms) / 1000)
  const units: [number, string, string, string, string][] = [
    [365 * 86400, 'year', 'years', 'ano', 'anos'],
    [30 * 86400, 'month', 'months', 'mês', 'meses'],
    [7 * 86400, 'week', 'weeks', 'semana', 'semanas'],
    [86400, 'day', 'days', 'dia', 'dias'],
    [3600, 'hour', 'hours', 'hora', 'horas'],
    [60, 'minute', 'minutes', 'minuto', 'minutos'],
  ]
  for (const [size, one, many, um, muitos] of units) {
    if (s >= size) {
      const n = Math.floor(s / size)
      return lang === 'pt' ? `${n} ${n === 1 ? um : muitos}` : `${n} ${n === 1 ? one : many}`
    }
  }
  return lang === 'pt' ? 'agora' : 'now'
}

export const UNCOMMITTED = '0000000000000000000000000000000000000000'
