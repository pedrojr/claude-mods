// Conflict markers: reading them out of a file and writing a choice back.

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
    const block: ConflictPart = { kind: 'conflict', ours: [], base: null, theirs: [], oursLabel: open[1] ?? '', theirsLabel: '', line: i + 1 }
    let where: 'ours' | 'base' | 'theirs' = 'ours'
    let j = i + 1
    let closed = false
    for (; j < lines.length; j++) {
      const line = lines[j]!
      if (where === 'ours' && BASE.test(line)) {
        where = 'base'
        block.base = []
      } else if (where !== 'theirs' && SPLIT.test(line)) where = 'theirs'
      else if (where === 'theirs' && CLOSE.test(line)) {
        block.theirsLabel = CLOSE.exec(line)?.[1] ?? ''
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

/** Writes the parts back as file text, markers and all, keeping the file's line ending. */
export function serialize(p: Parsed): string {
  const lines: string[] = []
  for (const part of p.parts) {
    if (part.kind === 'text') lines.push(...part.lines)
    else {
      lines.push(part.oursLabel ? `<<<<<<< ${part.oursLabel}` : '<<<<<<<', ...part.ours)
      if (part.base) lines.push('|||||||', ...part.base)
      lines.push('=======', ...part.theirs, part.theirsLabel ? `>>>>>>> ${part.theirsLabel}` : '>>>>>>>')
    }
  }
  return lines.join(p.eol) + (p.endsWithEol ? p.eol : '')
}

export type Choice = 'ours' | 'theirs' | 'both' | 'both-theirs-first' | 'base' | { text: string }

/** The lines a choice puts in place of a block. */
export function chosenLines(block: ConflictPart, choice: Choice): string[] {
  if (typeof choice === 'object') return choice.text === '' ? [] : choice.text.split(/\r?\n/)
  if (choice === 'ours') return block.ours
  if (choice === 'theirs') return block.theirs
  if (choice === 'base') return block.base ?? []
  if (choice === 'both') return [...block.ours, ...block.theirs]
  return [...block.theirs, ...block.ours]
}

/** Replaces the `index`-th conflict block (0-based) with a choice; the other blocks stay. */
export function resolveBlock(text: string, index: number, choice: Choice): string {
  const p = parseConflicts(text)
  let n = -1
  const parts: Part[] = p.parts.map(part => {
    if (part.kind !== 'conflict') return part
    n++
    return n === index ? { kind: 'text', lines: chosenLines(part, choice) } : part
  })
  // Neighbouring text parts join into one when written.
  return serialize({ ...p, parts })
}

/** Resolves every block the same way. */
export function resolveAll(text: string, choice: Exclude<Choice, { text: string }>): string {
  const p = parseConflicts(text)
  const parts: Part[] = p.parts.map(part => (part.kind === 'conflict' ? { kind: 'text', lines: chosenLines(part, choice) } : part))
  return serialize({ ...p, parts })
}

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
