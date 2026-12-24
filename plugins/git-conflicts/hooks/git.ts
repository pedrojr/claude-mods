// Git plumbing shared by the git mods: how to run git, and parsers for what it prints.
// Each git mod carries its own copy of this file so it installs on its own.
import type { EngineInterface as Engine } from 'claude-code'

export type GitResult = { ok: boolean; code: number; out: string; err: string }
export type Git = (args: readonly string[], init?: { stdin?: string; okCodes?: readonly number[] }) => Promise<GitResult>

// Set on every call, over the person's own configuration:
// - literal pathspecs: `[id].ts` names that file, not `i.ts` and `d.ts` too;
// - plain `a/` and `b/` prefixes, which `git apply` needs to read a hunk back;
// - no signature lines in the middle of a log.
const FIXED = [
  '--literal-pathspecs',
  '-c', 'core.quotepath=false',
  '-c', 'color.ui=false',
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
  '-c', 'log.showSignature=false',
]

/** Runs git in `cwd`, never asking for credentials or an editor, with paths printed as they are. */
export function gitIn($: Engine, cwd: string): Git {
  return async (args, init = {}) => {
    const argv = ['git', ...FIXED, ...args]
    const run = await $.process
      .run(argv, {
        cwd,
        env: { GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_PAGER: 'cat', LC_ALL: 'C' },
        ...(init.stdin !== undefined ? { stdin: init.stdin } : {}),
        timeoutMs: 60_000,
      })
      .catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: String(error) }))
    const okCodes = init.okCodes ?? [0]
    return { ok: okCodes.includes(run.exitCode), code: run.exitCode, out: run.stdout, err: run.stderr.trim() }
  }
}

/** The repository's top folder, or null outside a repository. */
export async function repoRoot(git: Git): Promise<string | null> {
  const r = await git(['rev-parse', '--show-toplevel'])
  return r.ok ? r.out.trim() : null
}

// ---------- status ----------

export type FileChange = {
  path: string
  /** The old path of a rename or copy. */
  orig?: string
  /** Index (staged) state: `M A D R C T` or `.` for none. */
  index: string
  /** Working-tree state: `M D T` or `.` for none; `?` for untracked. */
  work: string
  /** Unmerged: the file has a conflict. */
  conflict: boolean
}

export type Status = {
  branch: string
  upstream: string | null
  ahead: number
  behind: number
  files: FileChange[]
}

const xy = (field: string | undefined): { index: string; work: string } => ({ index: field?.[0] ?? '.', work: field?.[1] ?? '.' })

/** Parses `git status --porcelain=v2 -z --branch`. */
export function parseStatus(raw: string): Status {
  const status: Status = { branch: '', upstream: null, ahead: 0, behind: 0, files: [] }
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    if (!line) continue
    if (line.startsWith('# branch.head ')) status.branch = line.slice(14)
    else if (line.startsWith('# branch.upstream ')) status.upstream = line.slice(18)
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m) {
        status.ahead = Number(m[1])
        status.behind = Number(m[2])
      }
    } else if (line.startsWith('1 ')) {
      // 1 XY sub mH mI mW hH hI path
      const f = line.split(' ')
      status.files.push({ path: f.slice(8).join(' '), ...xy(f[1]), conflict: false })
    } else if (line.startsWith('2 ')) {
      // 2 XY sub mH mI mW hH hI Xscore path, then the original path as the next field
      const f = line.split(' ')
      status.files.push({ path: f.slice(9).join(' '), orig: parts[++i] ?? '', ...xy(f[1]), conflict: false })
    } else if (line.startsWith('u ')) {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const f = line.split(' ')
      status.files.push({ path: f.slice(10).join(' '), ...xy(f[1]), conflict: true })
    } else if (line.startsWith('? ')) {
      status.files.push({ path: line.slice(2), index: '.', work: '?', conflict: false })
    }
  }
  return status
}

export async function readStatus(git: Git): Promise<Status | null> {
  const r = await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'])
  return r.ok ? parseStatus(r.out) : null
}

// ---------- diff ----------

export type Hunk = { header: string; lines: string[] }
export type FileDiff = { head: string[]; hunks: Hunk[]; isBinary: boolean }

/** Splits the diff of one file into its header lines and hunks; lines keep a trailing `\r`. */
export function parseDiff(raw: string): FileDiff {
  const lines = raw.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const diff: FileDiff = { head: [], hunks: [], isBinary: false }
  for (const line of lines) {
    if (line.startsWith('@@')) diff.hunks.push({ header: line, lines: [] })
    else if (diff.hunks.length > 0) diff.hunks[diff.hunks.length - 1]!.lines.push(line)
    else {
      if (/^Binary files |^GIT binary patch/.test(line)) diff.isBinary = true
      diff.head.push(line)
    }
  }
  return diff
}

/** The header for a one-hunk patch. A rename's own header would move the file along with the hunk: it becomes a plain edit of the new path. */
function headOf(head: readonly string[]): string[] {
  if (!head.some(l => l.startsWith('rename from ') || l.startsWith('copy from '))) return [...head]
  const to = head.find(l => l.startsWith('+++ '))?.slice(4) ?? ''
  const from = to.replace(/^("?)b\//, '$1a/')
  return [`diff --git ${from.replace(/\t$/, '')} ${to.replace(/\t$/, '')}`, `--- ${from}`, `+++ ${to}`]
}

/** A patch holding one hunk of a file's diff, for `git apply`. */
export function hunkPatch(diff: FileDiff, index: number): string {
  const hunk = diff.hunks[index]
  if (!hunk) return ''
  return [...headOf(diff.head), hunk.header, ...hunk.lines].join('\n') + '\n'
}

/** Text a `Code` element can draw: no carriage returns or other control characters but tab and newline. */
export function drawable(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '�')
}

/** The hunks as one unified diff a `Code format="diff"` draws, cut to `max` characters. */
export function hunksText(hunks: readonly Hunk[], max = 30_000): { text: string; cut: boolean } {
  let text = ''
  for (const h of hunks) {
    const piece = drawable([h.header, ...h.lines].join('\n')) + '\n'
    if (text.length + piece.length > max) return { text, cut: true }
    text += piece
  }
  return { text, cut: false }
}

/** `+added -removed` counted over the hunks. */
export function countLines(hunks: readonly Hunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const h of hunks)
    for (const l of h.lines) {
      if (l.startsWith('+')) added++
      else if (l.startsWith('-')) removed++
    }
  return { added, removed }
}

// ---------- paths ----------

// git prints an untracked nested repository as `folder/`: the slash at the end is not part of the name.
const bare = (path: string): string => path.replace(/\/+$/, '')
export const baseName = (path: string): string => bare(path).slice(bare(path).lastIndexOf('/') + 1)
export const dirName = (path: string): string => (bare(path).includes('/') ? bare(path).slice(0, bare(path).lastIndexOf('/')) : '')
