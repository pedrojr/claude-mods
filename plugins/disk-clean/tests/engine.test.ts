import { describe, expect, test } from 'claude-code/testing'

import { clean, DAY, dirs, expand, files, glob, isProtected, isUuid, pruneOnly, scan, tree, treeAged } from '../hooks/engine'
import type { Entry, Fs, Stat } from '../hooks/engine'
import { ai, allItems, bytesText, clampDays, isChecked } from '../hooks/rules'
import type { Places } from '../hooks/rules'

const NOW = Date.parse('2026-12-12T12:00:00Z')
const OLD = NOW - 30 * DAY
const RECENT = NOW - 2 * DAY

type Node = { kind: 'file'; size: number; mtimeMs: number } | { kind: 'dir'; mtimeMs: number } | { kind: 'link' }

/** An in-memory file system keyed by lower-case path. */
function fakeFs(layout: Record<string, Node>) {
  const nodes = new Map<string, Node & { path: string }>()
  const add = (path: string, node: Node) => {
    nodes.set(path.toLowerCase(), { ...node, path })
    const cut = path.lastIndexOf('/')
    if (cut > 2 && !nodes.has(path.slice(0, cut).toLowerCase())) add(path.slice(0, cut), { kind: 'dir', mtimeMs: OLD })
  }
  for (const [path, node] of Object.entries(layout)) add(path, node)
  const removed: string[] = []
  const children = (dir: string) => [...nodes.values()].filter(n => n.path.toLowerCase().startsWith(`${dir.toLowerCase()}/`) && !n.path.slice(dir.length + 1).includes('/'))
  const fs: Fs = {
    async list(path) {
      const n = nodes.get(path.toLowerCase())
      if (!n || n.kind !== 'dir') throw new Error('ENOENT')
      return children(path).map(
        (c): Entry => ({
          name: c.path.slice(path.length + 1),
          kind: c.kind === 'link' ? 'other' : c.kind,
          size: c.kind === 'file' ? c.size : 0,
          mtimeMs: c.kind === 'file' ? c.mtimeMs : 0,
        }),
      )
    },
    async stat(path) {
      const n = nodes.get(path.toLowerCase())
      if (!n) throw new Error('ENOENT')
      return {
        kind: n.kind === 'link' ? 'other' : n.kind,
        size: n.kind === 'file' ? n.size : 0,
        mtimeMs: n.kind === 'link' ? 0 : n.mtimeMs,
        isLink: n.kind === 'link',
      } as Stat
    },
    async remove(path) {
      const n = nodes.get(path.toLowerCase())
      if (!n) throw new Error('ENOENT')
      if (n.kind === 'dir' && children(path).length > 0) throw new Error('ENOTEMPTY')
      nodes.delete(path.toLowerCase())
      removed.push(path)
    },
  }
  return { fs, removed, has: (p: string) => nodes.has(p.toLowerCase()) }
}

const file = (size: number, mtimeMs = OLD): Node => ({ kind: 'file', size, mtimeMs })
const opts = (extra: Partial<{ protectedRoots: string[] }> = {}) => ({ now: NOW, seen: new Set<string>(), protectedRoots: extra.protectedRoots ?? [] })

const PLACES: Places = {
  home: 'C:/Users/me',
  local: 'C:/Users/me/AppData/Local',
  roaming: 'C:/Users/me/AppData/Roaming',
  windir: 'C:/Windows',
  programdata: 'C:/ProgramData',
  sysdrive: 'C:',
  temp: 'C:/Users/me/AppData/Local/Temp',
}

describe('matching', () => {
  test('glob is case-insensitive with * and ?', () => {
    expect(glob('*.jsonl', 'A.JSONL')).toBe(true)
    expect(glob('Profile *', 'Profile 2')).toBe(true)
    expect(glob('inuse.*.lock', 'inuse.123.lock')).toBe(true)
    expect(glob('*.log', 'a.log.old')).toBe(false)
    expect(glob('?.txt', 'ab.txt')).toBe(false)
  })

  test('uuid names', () => {
    expect(isUuid('0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45')).toBe(true)
    expect(isUuid('memory')).toBe(false)
  })

  test('a drive root, the profile and its main folders are protected', () => {
    const roots = ['C:/Users/me', 'C:/Users/me/Downloads']
    expect(isProtected('C:', roots)).toBe(true)
    expect(isProtected('C:/', roots)).toBe(true)
    expect(isProtected('c:\\users\\me\\', roots)).toBe(true)
    expect(isProtected('C:/Users/me/Downloads', roots)).toBe(true)
    expect(isProtected('C:/Users/me/AppData/Local/Temp', roots)).toBe(false)
  })

  test('expand follows * in folder names', async () => {
    const { fs } = fakeFs({ 'C:/a/x1/c/f': file(1), 'C:/a/x2/c/f': file(1), 'C:/a/y/c/f': file(1) })
    expect((await expand(fs, 'C:/a/x*/c')).sort()).toEqual(['C:/a/x1/c', 'C:/a/x2/c'])
  })
})

describe('scan', () => {
  test('an aged tree takes only old files and never a link', async () => {
    const { fs } = fakeFs({
      'C:/t/old.tmp': file(100),
      'C:/t/new.tmp': file(50, RECENT),
      'C:/t/sub/deep.tmp': file(10),
      'C:/t/junction': { kind: 'link' },
    })
    const f = await scan(fs, [treeAged('C:/t', 7 * DAY)], opts())
    expect(f.bytes).toBe(110)
    expect(f.files).toBe(2)
    expect(f.targets.map(t => t.path).sort()).toEqual(['C:/t/old.tmp', 'C:/t/sub/deep.tmp'])
    expect(f.prune).toEqual(['C:/t'])
  })

  test('skip keeps a named folder out', async () => {
    const { fs } = fakeFs({ 'C:/t/claude/x/s.txt': file(5), 'C:/t/a.tmp': file(1) })
    const f = await scan(fs, [treeAged('C:/t', DAY, ['claude'])], opts())
    expect(f.targets.map(t => t.path)).toEqual(['C:/t/a.tmp'])
  })

  test('a root that is a link or protected is not walked', async () => {
    const { fs } = fakeFs({ 'C:/link': { kind: 'link' }, 'C:/Users/me/a.txt': file(1) })
    expect((await scan(fs, [tree('C:/link')], opts())).files).toBe(0)
    expect((await scan(fs, [tree('C:/Users/me')], opts({ protectedRoots: ['C:/Users/me'] }))).files).toBe(0)
  })

  test('session folders go whole, only when nothing in them is recent or locked', async () => {
    const id = (n: number) => `0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d4${n}`
    const { fs } = fakeFs({
      [`C:/p/${id(1)}/a.json`]: file(10),
      [`C:/p/${id(1)}/sub/b.json`]: file(20),
      [`C:/p/${id(2)}/a.json`]: file(10),
      [`C:/p/${id(2)}/b.json`]: file(10, RECENT),
      [`C:/p/${id(3)}/inuse.7.lock`]: file(0),
      'C:/p/memory/notes.md': file(5),
    })
    const f = await scan(fs, [dirs('C:/p', 'uuid', 15 * DAY, ['inuse.*.lock'])], opts())
    expect(f.targets.map(t => t.path)).toEqual([`C:/p/${id(1)}`])
    expect(f.bytes).toBe(30)
  })

  test('a file found by two items is counted once', async () => {
    const { fs } = fakeFs({ 'C:/t/a.log': file(10) })
    const seen = new Set<string>()
    const first = await scan(fs, [files('C:/t', ['*.log'])], { ...opts(), seen })
    const second = await scan(fs, [tree('C:/t')], { ...opts(), seen })
    expect(first.files).toBe(1)
    expect(second.files).toBe(0)
  })
})

describe('clean', () => {
  test('removes what was found, prunes empty folders, keeps the root', async () => {
    const { fs, has } = fakeFs({ 'C:/t/sub/a.tmp': file(100), 'C:/t/b.tmp': file(1) })
    const found = await scan(fs, [tree('C:/t')], opts())
    const r = await clean(fs, found, { since: NOW })
    expect(r).toEqual({ freed: 101, failed: 0, changed: 0 })
    expect(has('C:/t/sub')).toBe(false)
    expect(has('C:/t')).toBe(true)
  })

  test('a file written after the scan stays', async () => {
    const env = fakeFs({ 'C:/t/a.tmp': file(100) })
    const found = await scan(env.fs, [tree('C:/t')], opts())
    // Rewritten after the scan.
    const fs: Fs = { ...env.fs, stat: async p => ({ ...(await env.fs.stat(p)), mtimeMs: NOW + 1000 }) }
    const r = await clean(fs, found, { since: NOW })
    expect(r.changed).toBe(1)
    expect(env.has('C:/t/a.tmp')).toBe(true)
  })

  test('a file in use counts as failed', async () => {
    const env = fakeFs({ 'C:/t/a.tmp': file(100) })
    const found = await scan(env.fs, [tree('C:/t')], opts())
    const fs: Fs = { ...env.fs, remove: async () => Promise.reject(new Error('EBUSY')) }
    expect(await clean(fs, found, { since: NOW })).toEqual({ freed: 0, failed: 1, changed: 0 })
  })

  test('a session folder goes whole, but a link inside keeps it', async () => {
    const id = '0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45'
    const other = '1b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45'
    const { fs, has } = fakeFs({
      [`C:/p/${id}/a.json`]: file(10),
      [`C:/p/${id}/sub/b.json`]: file(20),
      [`C:/p/${other}/a.json`]: file(10),
      [`C:/p/${other}/elsewhere`]: { kind: 'link' },
    })
    const found = await scan(fs, [dirs('C:/p', 'uuid', DAY)], opts())
    const r = await clean(fs, found, { since: NOW })
    expect(has(`C:/p/${id}`)).toBe(false)
    expect(has(`C:/p/${other}`)).toBe(true)
    expect(has(`C:/p/${other}/elsewhere`)).toBe(true)
    expect(r.freed).toBe(40)
  })

  test('a session folder written or locked after the scan stays whole', async () => {
    const id = (n: number) => `0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d4${n}`
    const layout = { [`C:/p/${id(1)}/a.json`]: file(10), [`C:/p/${id(2)}/a.json`]: file(10), [`C:/p/${id(3)}/a.json`]: file(10) }
    const found = await scan(fakeFs(layout).fs, [dirs('C:/p', 'uuid', DAY, ['inuse.*.lock'])], opts())
    expect(found.targets.length).toBe(3)
    const { fs, has } = fakeFs({
      ...layout,
      [`C:/p/${id(1)}/sub/new.json`]: file(1, NOW + 1000),
      [`C:/p/${id(2)}/sub/inuse.7.lock`]: file(0),
    })
    const r = await clean(fs, found, { since: NOW })
    expect(r).toEqual({ freed: 10, failed: 0, changed: 2 })
    expect([1, 2, 3].map(n => has(`C:/p/${id(n)}/a.json`))).toEqual([true, true, false])
  })

  test('prune-only removes empty project folders', async () => {
    const { fs, has } = fakeFs({ 'C:/c/projects/p1/s.jsonl': file(1), 'C:/c/projects/p2/keep.jsonl': file(1, RECENT) })
    const found = await scan(fs, [files('C:/c/projects/*', ['*.jsonl'], 15 * DAY), pruneOnly('C:/c/projects')], opts())
    await clean(fs, found, { since: NOW })
    expect(has('C:/c/projects/p1')).toBe(false)
    expect(has('C:/c/projects/p2/keep.jsonl')).toBe(true)
  })
})

describe('rules', () => {
  test('ids are unique', () => {
    const ids = allItems(PLACES, 15).map(i => i.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('AI items come first, are on by default and show the days', () => {
    const items = ai(PLACES, 15)
    expect(items.length).toBeGreaterThanOrEqual(12)
    expect(items.every(i => i.on && i.label.pt.includes('15 dias') && i.label.en.includes('15 days'))).toBe(true)
    expect(allItems(PLACES, 15)[0]?.group).toBe('ai')
  })

  test('Claude Code keeps its memory folder', async () => {
    const { fs } = fakeFs({
      'C:/Users/me/.claude/projects/p/0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45.jsonl': file(10),
      'C:/Users/me/.claude/projects/p/memory/MEMORY.md': file(5),
    })
    const claude = ai(PLACES, 15).find(i => i.id === 'ai.claude-code')!
    const f = await scan(fs, claude.specs, opts())
    expect(f.targets.map(t => t.path)).toEqual(['C:/Users/me/.claude/projects/p/0b5a2c3e-1f0d-4c8e-9d61-2f1a8e0b7d45.jsonl'])
  })

  test('developer caches and admin items are off by default', () => {
    const items = allItems(PLACES, 15)
    expect(items.filter(i => i.group === 'dev').every(i => !i.on)).toBe(true)
    expect(items.find(i => i.id === 'system.windows-temp')?.on).toBe(false)
  })

  test('selection overrides the default', () => {
    expect(isChecked({ id: 'a', on: true }, {})).toBe(true)
    expect(isChecked({ id: 'a', on: true }, { a: false })).toBe(false)
  })

  test('days are clamped and sizes read well', () => {
    expect(clampDays(0)).toBe(1)
    expect(clampDays(900)).toBe(365)
    expect(clampDays(Number.NaN)).toBe(15)
    expect(bytesText(512)).toBe('512 B')
    expect(bytesText(1536)).toBe('1.5 KB')
    expect(bytesText(3 * 1024 ** 3)).toBe('3.0 GB')
  })
})
