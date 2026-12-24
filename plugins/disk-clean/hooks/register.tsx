import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { ItemView, Lang, Prefs, Snapshot } from '../types'
import { clean, scan } from './engine'
import type { Found, Fs } from './engine'
import { langOf, osLang, T } from './i18n'
import { allItems, bytesText, clampDays, GROUPS, isChecked, protectedRoots } from './rules'
import type { Item, Places } from './rules'

const PANE = 'disk-clean'
const COMMAND = 'clean'
const STORE_LANG = 'lang'
const STORE_SETTINGS = 'settings'
const DOCK_COLUMNS = 56
// How often a running scan or clean redraws the pane.
const TICK_MS = 250

const EMPTY: Snapshot = { phase: 'idle', items: [], done: 0, total: 0, current: '', scannedAt: 0, freed: 0 }
const DEFAULTS: Prefs = { days: 15, selection: {} }

// Change the tag when a field changes: it drops what an earlier version stored.
const snapshot = atom({ plugin: 'disk-clean', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const settings = atom({ plugin: 'disk-clean', key: 'prefs' } as const, DEFAULTS, { shape: 'prefs-1' })
const lang = atom({ plugin: 'disk-clean', key: 'lang' } as const, 'en' as Lang)

const ignore = (): void => {}

let places: Places | null = null
// What the last scan found, by item id. Lost on a reload: the pane then asks for a new scan.
const found = new Map<string, Found>()
let items: Item[] = []
let running: Promise<unknown> | null = null
// `read` answers what stood when its event began, so what may change during a long scan or
// a question is kept here too: the age asked for last, and how many scans have started.
let wantedDays: number | null = null
let scans = 0
let showDetails = false

const slash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')

async function findPlaces($: Engine): Promise<Places> {
  if (places) return places
  // `$.env.get` takes a literal name, so the variables the mod reads can be listed.
  const home = slash((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? 'C:/Users/Default')
  const local = slash((await $.env.get('LOCALAPPDATA')) ?? `${home}/AppData/Local`)
  places = {
    home,
    local,
    roaming: slash((await $.env.get('APPDATA')) ?? `${home}/AppData/Roaming`),
    windir: slash((await $.env.get('SystemRoot')) ?? 'C:/Windows'),
    programdata: slash((await $.env.get('ProgramData')) ?? 'C:/ProgramData'),
    sysdrive: slash((await $.env.get('SystemDrive')) ?? 'C:'),
    temp: slash((await $.env.get('TEMP')) ?? `${local}/Temp`),
  }
  return places
}

const fsOf = ($: Engine): Fs => ({
  list: path => $.fs.list(path),
  stat: path => $.fs.stat(path),
  remove: path => $.fs.remove(path),
})

/** Runs one scan or clean at a time. */
function exclusive<T>(work: () => Promise<T>): Promise<T> | null {
  if (running) return null
  const run = work().finally(() => {
    running = null
  })
  running = run
  return run
}

/** A throttled writer of the snapshot, so a long walk redraws a few times a second. */
function ticker($: Engine): (patch: Partial<Snapshot>) => void {
  let last = 0
  return patch => {
    const now = Date.now()
    if (now - last < TICK_MS) return
    last = now
    update($, snapshot, s => ({ ...s, ...patch })).catch(ignore)
  }
}

const viewOf = (item: Item, f: Found): ItemView => ({ id: item.id, group: item.group, bytes: f.bytes, files: f.files })

/** Scans, and again from the start when the age changes meanwhile: the list must match the age on screen. */
async function runScan($: Engine): Promise<void> {
  for (;;) {
    const days = wantedDays ?? (await read($, settings)).days
    if (await scanFor($, days)) return
  }
}

/** One scan for `days`; false when the age changed before it ended. */
async function scanFor($: Engine, days: number): Promise<boolean> {
  const p = await findPlaces($)
  const isStale = (): boolean => wantedDays !== null && wantedDays !== days
  scans += 1
  items = allItems(p, days)
  found.clear()
  const startedAt = await $.clock.now()
  const seen = new Set<string>()
  const roots = protectedRoots(p)
  const fs = fsOf($)
  const tick = ticker($)
  const l = await read($, lang)
  const views: ItemView[] = []
  await update($, snapshot, (): Snapshot => ({ ...EMPTY, phase: 'scanning', total: items.length, scannedAt: startedAt }))
  for (const [i, item] of items.entries()) {
    if (isStale()) return false
    const label = item.label[l]
    tick({ done: i, current: label })
    const f = await scan(fs, item.specs, { now: startedAt, seen, protectedRoots: roots }).catch(
      (): Found => ({ bytes: 0, files: 0, targets: [], prune: [] }),
    )
    if (f.targets.length === 0) continue
    found.set(item.id, f)
    views.push(viewOf(item, f))
    await update($, snapshot, s => ({ ...s, done: i + 1, current: label, items: [...views] }))
  }
  if (isStale()) return false
  await update($, snapshot, (s): Snapshot => ({ ...s, phase: 'scanned', done: items.length, current: '', items: [...views] }))
  return true
}

/** Bytes and count of the checked items the last scan found. */
async function checkedOf($: Engine): Promise<{ ids: string[]; bytes: number }> {
  const { selection } = await read($, settings)
  const { items: views } = await read($, snapshot)
  const byId = new Map(items.map(i => [i.id, i]))
  const ids = views.filter(v => {
    const item = byId.get(v.id)
    return item !== undefined && found.has(v.id) && isChecked(item, selection)
  })
  return { ids: ids.map(v => v.id), bytes: ids.reduce((n, v) => n + v.bytes, 0) }
}

async function runClean($: Engine, ids: readonly string[]): Promise<{ freed: number; failed: number; changed: number }> {
  const fs = fsOf($)
  const since = (await read($, snapshot)).scannedAt
  const total = ids.reduce((n, id) => n + (found.get(id)?.files ?? 0), 0)
  const tick = ticker($)
  let doneBefore = 0
  let freed = 0
  let failed = 0
  let changed = 0
  await update($, snapshot, (s): Snapshot => ({ ...s, phase: 'cleaning', done: 0, total, current: '', freed: 0 }))
  for (const id of ids) {
    const f = found.get(id)
    if (!f) continue
    const result = await clean(fs, f, {
      since,
      tick: (_, handled, path) => tick({ done: doneBefore + handled, current: path }),
    })
    doneBefore += f.files
    freed += result.freed
    failed += result.failed
    changed += result.changed
    found.delete(id)
    await update($, snapshot, s => ({
      ...s,
      done: doneBefore,
      freed,
      items: s.items.map(v => (v.id === id ? { ...v, freed: result.freed, failed: result.failed, changed: result.changed } : v)),
    }))
  }
  await update($, snapshot, (s): Snapshot => ({ ...s, phase: 'cleaned', done: total, current: '' }))
  return { freed, failed, changed }
}

async function saveSettings($: Engine, change: (s: Prefs) => Prefs): Promise<Prefs> {
  const next = await update($, settings, change)
  wantedDays = next.days
  await $.store.set(STORE_SETTINGS, next).catch(ignore)
  return next
}

async function setDays($: Engine, days: number): Promise<void> {
  const before = (await read($, settings)).days
  const after = clampDays(days)
  if (after === before) return
  await saveSettings($, s => ({ ...s, days: after }))
  // A new age changes what the AI items find: scan again, as wclear does. A scan under way starts over by itself.
  void exclusive(() => runScan($))?.catch(ignore)
}

async function toggle($: Engine, ids: readonly string[], value: boolean): Promise<void> {
  const byId = new Map(items.map(i => [i.id, i]))
  await saveSettings($, s => {
    const selection = { ...s.selection }
    for (const id of ids) {
      const item = byId.get(id)
      if (!item) continue
      // Only a choice away from the default is kept.
      if (value === item.on) delete selection[id]
      else selection[id] = value
    }
    return { ...s, selection }
  })
}

/** Asks, then deletes the checked items. Answers a line for the reply or the log. */
async function confirmAndClean($: Engine): Promise<string> {
  const t = T[await read($, lang)]
  if (running) return t.busy
  const asked = scans
  const { phase } = await read($, snapshot)
  if (phase !== 'scanned' || found.size === 0) return t.stale
  const { ids, bytes } = await checkedOf($)
  if (ids.length === 0) return t.nothing
  const answer = await $.ui.ask(t.confirm(bytesText(bytes), ids.length), { options: [t.yes, t.no] }).catch(() => t.no)
  if (answer !== t.yes) return t.cancelled
  if (running) return t.busy
  // Scanned again while the question was open: the answer was about another list.
  if (scans !== asked) return t.stale
  const run = exclusive(() => runClean($, ids))
  if (!run) return t.busy
  const r = await run
  return t.done(bytesText(r.freed), r.failed, r.changed)
}

/** The scan as text, for surfaces that draw no pane. */
async function reportText($: Engine): Promise<string> {
  const l = await read($, lang)
  const t = T[l]
  // The scan may have been another event's: an update that changes nothing answers the list of now.
  const { items: views } = await update($, snapshot, s => ({ ...s }))
  if (views.length === 0) return t.nothing
  const { selection } = await read($, settings)
  const byId = new Map(items.map(i => [i.id, i]))
  const lines: string[] = []
  for (const g of GROUPS) {
    const rows = views.filter(v => v.group === g)
    if (rows.length === 0) continue
    lines.push('', `${t.groups[g]}`)
    for (const v of rows) {
      const item = byId.get(v.id)
      if (!item) continue
      lines.push(`  [${isChecked(item, selection) ? 'x' : ' '}] ${item.label[l]}: ${bytesText(v.bytes)}`)
    }
  }
  const total = views.reduce((n, v) => n + v.bytes, 0)
  const { bytes } = await checkedOf($)
  return t.report(lines, bytesText(total), bytesText(bytes))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const saved = langOf(await $.store.get(STORE_LANG).catch(() => undefined))
    const l = saved ?? 'en'
    await update($, lang, () => l)
    void osLang($)
      .then(async got => {
        if (got !== (await read($, lang))) await update($, lang, () => got)
        if (got !== saved) await $.store.set(STORE_LANG, got)
      })
      .catch(ignore)
    const stored = (await $.store.get(STORE_SETTINGS).catch(() => undefined)) as Partial<Prefs> | undefined
    if (stored && typeof stored === 'object') {
      await update($, settings, () => ({
        days: clampDays(Number(stored.days ?? DEFAULTS.days)),
        selection: stored.selection && typeof stored.selection === 'object' ? { ...stored.selection } : {},
      }))
    }
    // A reload in the middle of a scan or clean ended it: without this the pane would wait for it forever.
    if (!running) await update($, snapshot, s => (s.phase === 'scanning' || s.phase === 'cleaning' ? EMPTY : s))
    await $.command.register({
      name: COMMAND,
      description: T[l].command,
      argumentHint: '[days | run]',
      immediate: true,
    })
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const t = T[await read($, lang)]
    const arg = (e.args ?? '').trim().toLowerCase()
    if (arg === 'run') return { text: await confirmAndClean($) }
    if (arg !== '' && !/^\d+$/.test(arg)) return { text: t.usage }
    if (arg !== '') await saveSettings($, s => ({ ...s, days: clampDays(Number(arg)) }))
    const opened = await $.ui.open({ id: PANE, title: t.title, columns: DOCK_COLUMNS, focus: true }).catch(() => null)
    const scanning = exclusive(() => runScan($))
    if (opened?.isPlaced) {
      scanning?.catch(ignore)
      return { text: arg !== '' ? t.daysSet(clampDays(Number(arg))) : t.opened }
    }
    // No pane here: wait for the scan and answer with the list.
    await (scanning ?? running)?.catch(ignore)
    return { text: await reportText($) }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const { days, selection } = await read($, settings)
    const l = await read($, lang)
    const t = T[l]
    // After a reload the list is rebuilt for the labels; the targets need a new scan.
    if (items.length === 0 && snap.items.length > 0) items = allItems(await findPlaces($), days)
    const byId = new Map(items.map(i => [i.id, i]))
    const views = snap.items.filter(v => byId.has(v.id))
    const isBusy = snap.phase === 'scanning' || snap.phase === 'cleaning'
    const checked = views.filter(v => isChecked(byId.get(v.id)!, selection))
    const checkedBytes = checked.reduce((n, v) => n + v.bytes, 0)
    const totalBytes = views.reduce((n, v) => n + v.bytes, 0)
    const canClean = snap.phase === 'scanned' && found.size > 0 && checked.length > 0

    const status =
      snap.phase === 'idle'
        ? t.idle
        : snap.phase === 'scanning'
          ? t.scanning(snap.done, snap.total, snap.current)
          : snap.phase === 'cleaning'
            ? t.cleaning(snap.done, snap.total)
            : snap.phase === 'cleaned'
              ? t.cleaned(bytesText(snap.freed))
              : views.length === 0
                ? t.nothing
                : t.scanned(bytesText(totalBytes), views.length, bytesText(checkedBytes))
    const box = (state: boolean | 'some'): string => (state === 'some' ? '▣' : state ? '☑' : '☐')
    const allState = checked.length === 0 ? false : checked.length === views.length ? true : 'some'

    return (
      <Box flexDirection="column">
        <Text weight="bold" color={snap.phase === 'cleaned' ? 'success' : undefined}>
          {status}
        </Text>
        {snap.phase === 'cleaning' && snap.current !== '' && <Text dimColor>{snap.current}</Text>}
        {snap.phase === 'scanned' && views.length > 0 && found.size === 0 && <Text color="warning">{t.stale}</Text>}

        <Box flexDirection="row" gap={2} marginTop={1}>
          {!isBusy && (
            <Button key="rescan" plain hotkey="r" onPress={() => void exclusive(() => runScan($))?.catch(ignore)}>
              {t.rescan}
            </Button>
          )}
          <Button key="fewer" plain hotkey="-" onPress={() => void setDays($, days - 1).catch(ignore)}>
            {t.fewer}
          </Button>
          <Text>{t.days(days)}</Text>
          <Button key="more" plain hotkey="+" onPress={() => void setDays($, days + 1).catch(ignore)}>
            {t.more}
          </Button>
          <Button key="details" plain hotkey="d" onPress={() => {
            showDetails = !showDetails
            void update($, snapshot, s => ({ ...s })).catch(ignore)
          }}>
            {showDetails ? t.hideDetails : t.details}
          </Button>
        </Box>

        {canClean && (
          <Box marginTop={1}>
            <Button key="clean" variant="primary" hotkey="x" onPress={() => void confirmAndClean($).then(line => $.ui.toast(line)).catch(ignore)}>
              {t.clean(bytesText(checkedBytes))}
            </Button>
          </Box>
        )}

        {views.length > 0 && (
          <Box marginTop={1}>
            <Button
              key="all"
              plain
              dimColor
              onPress={() => void toggle($, views.map(v => v.id), allState !== true).catch(ignore)}
            >
              {`${box(allState)} ${t.checkAll(checked.length, views.length)}`}
            </Button>
          </Box>
        )}

        {GROUPS.map(g => {
          const rows = views.filter(v => v.group === g)
          if (rows.length === 0) return null
          const onCount = rows.filter(v => isChecked(byId.get(v.id)!, selection)).length
          const groupState = onCount === 0 ? false : onCount === rows.length ? true : 'some'
          const groupBytes = rows.reduce((n, v) => n + v.bytes, 0)
          return (
            <Box key={`g:${g}`} flexDirection="column" marginTop={1}>
              <Box flexDirection="row" justifyContent="space-between">
                <Button key={`group:${g}`} plain onPress={() => void toggle($, rows.map(v => v.id), groupState !== true).catch(ignore)}>
                  {`${box(groupState)} ${t.groups[g]}`}
                </Button>
                <Text weight="bold">{bytesText(groupBytes)}</Text>
              </Box>
              {rows.map(v => {
                const item = byId.get(v.id)!
                const isOn = isChecked(item, selection)
                return (
                  <Box key={`i:${v.id}`} flexDirection="column">
                    <Box flexDirection="row" justifyContent="space-between">
                      <Button key={`item:${v.id}`} plain dimColor={!isOn} onPress={() => void toggle($, [v.id], !isOn).catch(ignore)}>
                        {`  ${box(isOn)} ${item.label[l]}`}
                      </Button>
                      <Text dimColor={!isOn} color={v.freed !== undefined ? 'success' : undefined}>
                        {v.freed !== undefined ? t.freedRow(bytesText(v.freed)) : bytesText(v.bytes)}
                      </Text>
                    </Box>
                    {(v.failed ?? 0) > 0 && <Text color="warning">{`      ${t.failed(v.failed ?? 0)}`}</Text>}
                    {(v.changed ?? 0) > 0 && <Text color="warning">{`      ${t.changed(v.changed ?? 0)}`}</Text>}
                    {showDetails && <Text dimColor>{`      ${item.detail[l]}`}</Text>}
                  </Box>
                )
              })}
            </Box>
          )
        })}
      </Box>
    )
  })
}
