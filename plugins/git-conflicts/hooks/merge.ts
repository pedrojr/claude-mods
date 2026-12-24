// Conflict markers: reading them out of a file and putting a choice in their place.

export type TextPart = { kind: 'text'; lines: string[] }
export type ConflictPart = {
  kind: 'conflict'
  ours: string[]
  /** The common ancestor, under `merge.conflictStyle=diff3` or `zdiff3`. */
  base: string[] | null
  theirs: string[]
  oursLabel: string
  theirsLabel: string
  /** 1-based line of the `<<<<<<<` marker. */
  line: number
  /** 1-based lines of the `|||||||` (null without a base), `=======` and `>>>>>>>` markers. */
  baseLine: number | null
  splitLine: number
  endLine: number
}
export type Part = TextPart | ConflictPart
export type Parsed = { parts: Part[]; eol: '\n' | '\r\n'; endsWithEol: boolean }

const OPEN = /^<{7}(?: (.*))?$/
const BASE = /^\|{7}(?: (.*))?$/
const SPLIT = /^={7}$/
const CLOSE = /^>{7}(?: (.*))?$/

/** Splits a file into plain text and conflict blocks. A block left open at the end stays plain text. */
export function parseConflicts(text: string): Parsed {
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n'
  const endsWithEol = text.endsWith('\n')
  const lines = text.split(/\r?\n/)
  if (endsWithEol) lines.pop()
  const parts: Part[] = []
  const pushText = (line: string) => {
    const last = parts[parts.length - 1]
    if (last?.kind === 'text') last.lines.push(line)
    else parts.push({ kind: 'text', lines: [line] })
  }
  let i = 0
  while (i < lines.length) {
    const open = OPEN.exec(lines[i]!)
    if (!open) {
      pushText(lines[i]!)
      i++
      continue
    }
    const block: ConflictPart = { kind: 'conflict', ours: [], base: null, theirs: [], oursLabel: open[1] ?? '', theirsLabel: '', line: i + 1, baseLine: null, splitLine: 0, endLine: 0 }
    let where: 'ours' | 'base' | 'theirs' = 'ours'
    let j = i + 1
    let closed = false
    for (; j < lines.length; j++) {
      const line = lines[j]!
      if (where === 'ours' && BASE.test(line)) {
        where = 'base'
        block.base = []
        block.baseLine = j + 1
      } else if (where !== 'theirs' && SPLIT.test(line)) {
        where = 'theirs'
        block.splitLine = j + 1
      }
      else if (where === 'theirs' && CLOSE.test(line)) {
        block.theirsLabel = CLOSE.exec(line)?.[1] ?? ''
        block.endLine = j + 1
        closed = true
        break
      } else if (where === 'ours') block.ours.push(line)
      else if (where === 'base') block.base!.push(line)
      else block.theirs.push(line)
    }
    if (!closed) {
      // No closing marker: not a conflict after all.
      for (let k = i; k < lines.length; k++) pushText(lines[k]!)
      break
    }
    parts.push(block)
    i = j + 1
  }
  return { parts, eol, endsWithEol }
}

export const conflictsOf = (p: Parsed): ConflictPart[] => p.parts.filter((x): x is ConflictPart => x.kind === 'conflict')

export type Choice = 'ours' | 'theirs' | 'both' | 'both-theirs-first' | 'base' | { text: string }

/** The lines a choice puts in place of a block, out of the file's own lines: each keeps its line ending. */
function chosenLines(raw: readonly string[], b: ConflictPart, choice: Choice, eol: string): string[] {
  const ours = raw.slice(b.line, (b.baseLine ?? b.splitLine) - 1)
  const theirs = raw.slice(b.splitLine, b.endLine - 1)
  if (typeof choice === 'object') return choice.text === '' ? [] : choice.text.split(/\r?\n/).map(l => (eol === '\r\n' ? `${l}\r` : l))
  if (choice === 'ours') return ours
  if (choice === 'theirs') return theirs
  if (choice === 'base') return b.baseLine === null ? [] : raw.slice(b.baseLine, b.splitLine - 1)
  return choice === 'both' ? [...ours, ...theirs] : [...theirs, ...ours]
}

/** Puts a choice in place of the picked blocks; every other line of the file stays byte for byte. */
function resolve(text: string, choice: Choice, isPicked: (index: number) => boolean): string {
  const p = parseConflicts(text)
  const raw = text.split('\n')
  const out: string[] = []
  let at = 0
  conflictsOf(p).forEach((b, i) => {
    if (!isPicked(i)) return
    out.push(...raw.slice(at, b.line - 1), ...chosenLines(raw, b, choice, p.eol))
    at = b.endLine
  })
  out.push(...raw.slice(at))
  const joined = out.join('\n')
  // A block that ended the file with no line break leaves none, not half of one.
  return p.endsWithEol ? joined : joined.replace(/\r$/, '')
}

/** Replaces the `index`-th conflict block (0-based) with a choice; the other blocks stay. */
export const resolveBlock = (text: string, index: number, choice: Choice): string => resolve(text, choice, i => i === index)

/** Resolves every block the same way. */
export const resolveAll = (text: string, choice: Exclude<Choice, { text: string }>): string => resolve(text, choice, () => true)

/** The lines of plain text just before and after block `index`, for context. */
export function around(p: Parsed, index: number, count: number): { before: string[]; after: string[] } {
  let n = -1
  for (let i = 0; i < p.parts.length; i++) {
    const part = p.parts[i]!
    if (part.kind !== 'conflict') continue
    n++
    if (n !== index) continue
    const prev = p.parts[i - 1]
    const next = p.parts[i + 1]
    return {
      before: prev?.kind === 'text' ? prev.lines.slice(-count) : [],
      after: next?.kind === 'text' ? next.lines.slice(0, count) : [],
    }
  }
  return { before: [], after: [] }
}

export type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/** How an unmerged file's two sides left it, from its porcelain `XY`. */
export function conflictKind(xy: string): 'both-modified' | 'both-added' | 'deleted-by-them' | 'deleted-by-us' | 'both-deleted' | 'other' {
  switch (xy) {
    case 'UU':
      return 'both-modified'
    case 'AA':
      return 'both-added'
    case 'UD':
      return 'deleted-by-them'
    case 'DU':
      return 'deleted-by-us'
    case 'DD':
      return 'both-deleted'
    default:
      return 'other'
  }
}
