// Scans and cleans folders, in the way wclear's fsrule.rs does: symbolic links
// and junctions are never followed nor removed, whole folders such as a drive
// root or the user profile are never walked, a file found by two items is
// taken once, and anything written after the scan started is left alone.

export const DAY = 24 * 60 * 60 * 1000

// Windows stamps files from a coarse clock (about 15 ms, 2 s on FAT): a file
// written right after the scan started can carry an earlier time.
const SLACK_MS = 2000
// Directories listed, or files removed, at the same time.
const POOL = 16

export type Entry = { name: string; kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number }
export type Stat = { kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number; isLink: boolean }

/** The file system calls the engine needs: `$.fs` in the mod, a fake in tests. */
export interface Fs {
  list(path: string): Promise<readonly Entry[]>
  stat(path: string): Promise<Stat>
  remove(path: string): Promise<void>
}

/** One place to look. */
export type Spec =
  /**
   * Files under `root` whose name matches one of `patterns` (all when empty),
   * at least `minAgeMs` old. `root` may hold `*` in its folder names. `skip`
   * names folders and files never taken, at any depth. With `prune`, the
   * empty subfolders of `root` go after the clean.
   */
  | { kind: 'files'; root: string; patterns: string[]; recurse: boolean; minAgeMs: number; prune: boolean; skip?: string[] }
  /**
   * Whole folders under `parent` whose name matches `name` (`uuid`, or a
   * glob), where nothing changed for `minAgeMs`. A folder holding a file
   * that matches `keepIf` (a running session's lock) is left alone.
   */
  | { kind: 'dirs'; parent: string; name: string; minAgeMs: number; keepIf: string[] }
  /** Takes nothing; removes the empty subfolders of `root` after the clean. */
  | { kind: 'prune'; root: string }

export const tree = (root: string, skip?: string[]): Spec => ({ kind: 'files', root, patterns: [], recurse: true, minAgeMs: 0, prune: true, skip })
export const treeAged = (root: string, minAgeMs: number, skip?: string[]): Spec => ({
  kind: 'files',
  root,
  patterns: [],
  recurse: true,
  minAgeMs,
  prune: true,
  skip,
})
export const files = (root: string, patterns: string[], minAgeMs = 0, skip?: string[]): Spec => ({
  kind: 'files',
  root,
  patterns,
  recurse: false,
  minAgeMs,
  prune: false,
  skip,
})
export const filesDeep = (root: string, patterns: string[], minAgeMs = 0): Spec => ({ kind: 'files', root, patterns, recurse: true, minAgeMs, prune: false })
export const dirs = (parent: string, name: string, minAgeMs: number, keepIf: string[] = []): Spec => ({ kind: 'dirs', parent, name, minAgeMs, keepIf })
export const pruneOnly = (root: string): Spec => ({ kind: 'prune', root })

export type Target =
  | { kind: 'file'; path: string; size: number }
  | { kind: 'dir'; path: string; size: number; files: number; keepIf: string[] }

export type Found = {
  bytes: number
  files: number
  targets: Target[]
  /** Folders whose empty subfolders go after the clean. */
  prune: string[]
}

export type Cleaned = {
  freed: number
  /** Entries that could not be removed (in use, no permission). */
  failed: number
  /** Entries left alone because they changed after the scan. */
  changed: number
}

/** Case-insensitive match with `*` (any run) and `?` (one character). */
export function glob(pattern: string, name: string): boolean {
  const p = pattern.toLowerCase()
  const n = name.toLowerCase()
  let pi = 0
  let ni = 0
  let star = -1
  let mark = 0
  while (ni < n.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === n[ni])) {
      pi += 1
      ni += 1
    } else if (pi < p.length && p[pi] === '*') {
      star = pi
      mark = ni
      pi += 1
    } else if (star >= 0) {
      pi = star + 1
      mark += 1
      ni = mark
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi] === '*') pi += 1
  return pi === p.length
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (name: string): boolean => UUID.test(name)

const nameMatches = (name: string, pattern: string): boolean => (pattern === 'uuid' ? isUuid(name) : glob(pattern, name))

/** A path's comparison key: lower case, forward slashes, no trailing slash. */
export const key = (path: string): string => path.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '')

export const join = (base: string, name: string): string => `${base.replace(/[\\/]+$/, '')}/${name}`

/** Runs `work` on each item, at most `POOL` at a time. */
async function pool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const runners = Array.from({ length: Math.min(POOL, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next] as T
      next += 1
      await work(item)
    }
  })
  await Promise.all(runners)
}

const listOf = (fs: Fs, path: string): Promise<readonly Entry[]> => fs.list(path).catch(() => [] as Entry[])

const isLink = (fs: Fs, path: string): Promise<boolean> =>
  fs.stat(path).then(
    s => s.isLink,
    () => true, // missing or refused: not walked
  )

/** Expands `*` and `?` in folder names. Paths without wildcards come back as they are. */
export async function expand(fs: Fs, path: string): Promise<string[]> {
  const parts = path.split(/[\\/]+/)
  let out = [parts[0] ?? '']
  for (const part of parts.slice(1)) {
    if (part === '') continue
    if (/[*?]/.test(part)) {
      const next: string[] = []
      for (const base of out) {
        for (const e of await listOf(fs, base === '' ? '/' : base)) {
          if (e.kind === 'dir' && glob(part, e.name)) next.push(join(base, e.name))
        }
      }
      out = next
    } else {
      out = out.map(base => join(base, part))
    }
    if (out.length === 0) break
  }
  return out
}

/** Folders never walked as a whole: a drive root, the system folder, the user profile and its main folders. */
export function isProtected(path: string, protectedRoots: readonly string[]): boolean {
  const p = key(path)
  if (p === '' || /^[a-z]:$/.test(p) || p.split('/').filter(Boolean).length <= 1) return true
  return protectedRoots.some(r => key(r) === p)
}

const isOld = (mtimeMs: number, minAgeMs: number, now: number): boolean =>
  // An unknown date counts as just changed: kept.
  minAgeMs <= 0 || (mtimeMs > 0 && now - mtimeMs >= minAgeMs)

export type ScanOptions = {
  now: number
  /** Paths already taken by another item, by `key`. Shared across the items of one scan. */
  seen: Set<string>
  protectedRoots: readonly string[]
  /** Called now and then with the running totals and the path at hand. */
  tick?: (bytes: number, files: number, path: string) => void
}

type TreeStats = { bytes: number; files: number; newest: number; locked: boolean }

async function treeStats(fs: Fs, root: string, keepIf: readonly string[]): Promise<TreeStats> {
  const stats: TreeStats = { bytes: 0, files: 0, newest: 0, locked: false }
  let level = [root]
  while (level.length > 0 && !stats.locked) {
    const below: string[] = []
    await pool(level, async dir => {
      for (const e of await listOf(fs, dir)) {
        if (e.kind === 'dir') below.push(join(dir, e.name))
        else if (e.kind === 'file') {
          if (keepIf.some(k => glob(k, e.name))) stats.locked = true
          stats.bytes += e.size
          stats.files += 1
          stats.newest = Math.max(stats.newest, e.mtimeMs)
        }
      }
    })
    level = below
  }
  if (stats.files === 0) {
    stats.newest = await fs.stat(root).then(
      s => s.mtimeMs,
      () => Date.now(),
    )
  }
  return stats
}

/** Walks the specs and returns what they would take. Removes nothing. */
export async function scan(fs: Fs, specs: readonly Spec[], options: ScanOptions): Promise<Found> {
  const { now, seen, protectedRoots, tick } = options
  const found: Found = { bytes: 0, files: 0, targets: [], prune: [] }
  for (const spec of specs) {
    if (spec.kind === 'prune') {
      for (const root of await expand(fs, spec.root)) {
        if (!isProtected(root, protectedRoots) && !(await isLink(fs, root))) found.prune.push(root)
      }
      continue
    }
    if (spec.kind === 'dirs') {
      for (const parent of await expand(fs, spec.parent)) {
        if (isProtected(parent, protectedRoots) || (await isLink(fs, parent))) continue
        const candidates = (await listOf(fs, parent)).filter(e => e.kind === 'dir' && nameMatches(e.name, spec.name))
        for (const dir of candidates) {
          const path = join(parent, dir.name)
          const k = key(path)
          if (seen.has(k)) continue
          const stats = await treeStats(fs, path, spec.keepIf)
          if (stats.locked || now - stats.newest < spec.minAgeMs) continue
          seen.add(k)
          found.bytes += stats.bytes
          found.files += Math.max(1, stats.files)
          found.targets.push({ kind: 'dir', path, size: stats.bytes, files: stats.files, keepIf: spec.keepIf })
          tick?.(found.bytes, found.files, path)
        }
      }
      continue
    }
    const skip = (spec.skip ?? []).map(s => s.toLowerCase())
    for (const root of await expand(fs, spec.root)) {
      if ((spec.recurse || spec.prune) && isProtected(root, protectedRoots)) continue
      if (await isLink(fs, root)) continue
      if (spec.prune) found.prune.push(root)
      let level = [root]
      while (level.length > 0) {
        const below: string[] = []
        await pool(level, async dir => {
          for (const e of await listOf(fs, dir)) {
            if (skip.includes(e.name.toLowerCase())) continue
            if (e.kind === 'dir') {
              if (spec.recurse) below.push(join(dir, e.name))
              continue
            }
            // A link (`other`) is never taken.
            if (e.kind !== 'file') continue
            if (spec.patterns.length > 0 && !spec.patterns.some(p => glob(p, e.name))) continue
            if (!isOld(e.mtimeMs, spec.minAgeMs, now)) continue
            const path = join(dir, e.name)
            const k = key(path)
            if (seen.has(k)) continue
            seen.add(k)
            found.bytes += e.size
            found.files += 1
            found.targets.push({ kind: 'file', path, size: e.size })
          }
          tick?.(found.bytes, found.files, dir)
        })
        level = below
      }
    }
  }
  return found
}

export type CleanOptions = {
  /** Epoch ms the scan started: anything written after it stays. */
  since: number
  /** Called now and then with the bytes freed, the entries handled and the path at hand. */
  tick?: (freed: number, handled: number, path: string) => void
}

/** Removes a folder tree, keeping what changed after `since` and every link. */
async function removeTree(fs: Fs, root: string, since: number, out: Cleaned): Promise<boolean> {
  const entries = await fs.list(root).catch(() => null)
  if (entries === null) return false
  let isEmpty = true
  const sub: string[] = []
  const victims: Entry[] = []
  for (const e of entries) {
    if (e.kind === 'dir') sub.push(join(root, e.name))
    else if (e.kind === 'file') victims.push(e)
    else isEmpty = false // a link stays, and so does the folder holding it
  }
  await pool(victims, async e => {
    if (e.mtimeMs >= since - SLACK_MS) {
      out.changed += 1
      isEmpty = false
      return
    }
    try {
      await fs.remove(join(root, e.name))
      out.freed += e.size
    } catch {
      out.failed += 1
      isEmpty = false
    }
  })
  for (const dir of sub) {
    if (!(await removeTree(fs, dir, since, out))) isEmpty = false
  }
  if (!isEmpty) return false
  return fs.remove(root).then(
    () => true,
    () => false,
  )
}

/** Removes the empty folders below `root` (not `root` itself), bottom-up. Links stay. */
export async function pruneEmpty(fs: Fs, root: string): Promise<void> {
  const visit = async (dir: string): Promise<boolean> => {
    const entries = await fs.list(dir).catch(() => null)
    if (entries === null) return false
    let isEmpty = true
    for (const e of entries) {
      if (e.kind !== 'dir') {
        isEmpty = false
        continue
      }
      const child = join(dir, e.name)
      if ((await visit(child)) && (await fs.remove(child).then(() => true, () => false))) continue
      isEmpty = false
    }
    return isEmpty
  }
  await visit(root)
}

/** Removes what a scan found, leaving alone what changed after it. */
export async function clean(fs: Fs, found: Found, options: CleanOptions): Promise<Cleaned> {
  const { since, tick } = options
  const out: Cleaned = { freed: 0, failed: 0, changed: 0 }
  let handled = 0
  const fileTargets = found.targets.filter((t): t is Extract<Target, { kind: 'file' }> => t.kind === 'file')
  const dirTargets = found.targets.filter((t): t is Extract<Target, { kind: 'dir' }> => t.kind === 'dir')

  await pool(fileTargets, async t => {
    const now = await fs.stat(t.path).catch(() => null)
    if (now === null) {
      // Already gone.
    } else if (now.isLink || now.kind !== 'file' || now.mtimeMs >= since - SLACK_MS) {
      out.changed += 1
    } else {
      try {
        await fs.remove(t.path)
        out.freed += now.size
      } catch {
        out.failed += 1
      }
    }
    handled += 1
    if (handled % 200 === 0) tick?.(out.freed, handled, t.path)
  })

  for (const t of dirTargets) {
    const now = await fs.stat(t.path).catch(() => null)
    if (now !== null) {
      // A session opened again since the scan holds its lock, or wrote to its folder: all of it stays.
      const stats = await treeStats(fs, t.path, t.keepIf)
      if (now.isLink || stats.locked || stats.newest >= since - SLACK_MS) out.changed += 1
      else await removeTree(fs, t.path, since, out)
    }
    handled += Math.max(1, t.files)
    tick?.(out.freed, handled, t.path)
  }

  for (const root of found.prune) await pruneEmpty(fs, root)
  tick?.(out.freed, handled, '')
  return out
}
