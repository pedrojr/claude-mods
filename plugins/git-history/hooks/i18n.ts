import type { EngineInterface as Engine } from 'claude-code'

import type { Lang } from '../types'

/** `pt-BR`, `pt_PT.UTF-8`, `Portuguese` read as pt; `en-US` as en; anything else is null. */
export function langOf(value: unknown): Lang | null {
  if (typeof value !== 'string') return null
  const v = value.trim().replace(/^[("'\s]+/, '')
  if (/^pt|^portugu/i.test(v)) return 'pt'
  if (/^en/i.test(v)) return 'en'
  return null
}

let found: Promise<Lang> | null = null

/** The operating system's display language; English when it has no translation. Read once per module load. */
export function osLang($: Engine): Promise<Lang> {
  found ??= (async (): Promise<Lang> => {
    const os = await $.env.get('OS')
    if (os === 'Windows_NT') {
      const out = await $.process.run(['powershell', '-NoProfile', '-Command', '(Get-UICulture).Name']).catch(() => null)
      const fromWindows = out?.exitCode === 0 ? langOf(out.stdout) : null
      if (fromWindows) return fromWindows
    }
    return langOf(await $.env.get('LC_ALL')) ?? langOf(await $.env.get('LANG')) ?? 'en'
  })().catch(() => 'en' as Lang)
  return found
}


const pt = {
  command: 'Histórico e blame: commits do repositório ou de um arquivo, quem mudou cada linha e histórico de um trecho',
  hint: '[arquivo] [linhas]',
  title: 'Histórico',
  opened: 'Painel de histórico aberto.',
  noRepo: 'Esta pasta não é um repositório git.',
  loading: 'Lendo o histórico…',
  outside: (p: string) => `${p} não está neste repositório.`,
  file: 'Arquivo (vazio = repositório todo)',
  repo: 'Repositório todo',
  recent: 'Recentes:',
  log: 'Histórico',
  blame: 'Blame',
  lines: 'Linhas',
  needFile: 'Escolha um arquivo para usar blame ou histórico de linhas.',
  range: 'Linhas (ex.: 10-40)',
  badRange: 'Intervalo inválido. Use 10-40, 10,40 ou 25.',
  noCommits: 'Nenhum commit.',
  uncommitted: 'Não commitado',
  page: (from: number, to: number, total: number) => `linhas ${from}–${to} de ${total}`,
  prev: '◀',
  next: '▶',
  files: (n: number) => `${n} arquivo${n === 1 ? '' : 's'}`,
  noDiff: 'Sem diferenças de texto.',
  cut: 'Diff cortado.',
  more: (n: number) => `Mostrando os ${n} mais recentes.`,
  ago: (age: string) => `há ${age}`,
  copy: 'copiar hash',
  copied: (h: string) => `${h} copiado.`,
  blameIt: 'blame',
}

const en: typeof pt = {
  command: 'History and blame: commits of the repository or a file, who changed each line, and the history of a range',
  hint: '[file] [lines]',
  title: 'History',
  opened: 'History pane opened.',
  noRepo: 'This folder is not a git repository.',
  loading: 'Reading the history…',
  outside: (p: string) => `${p} is not in this repository.`,
  file: 'File (empty = whole repository)',
  repo: 'Whole repository',
  recent: 'Recent:',
  log: 'History',
  blame: 'Blame',
  lines: 'Lines',
  needFile: 'Pick a file to use blame or line history.',
  range: 'Lines (e.g. 10-40)',
  badRange: 'Invalid range. Use 10-40, 10,40 or 25.',
  noCommits: 'No commits.',
  uncommitted: 'Not committed',
  page: (from: number, to: number, total: number) => `lines ${from}–${to} of ${total}`,
  prev: '◀',
  next: '▶',
  files: (n: number) => `${n} file${n === 1 ? '' : 's'}`,
  noDiff: 'No text differences.',
  cut: 'Diff cut short.',
  more: (n: number) => `Showing the ${n} most recent.`,
  ago: (age: string) => `${age} ago`,
  copy: 'copy hash',
  copied: (h: string) => `${h} copied.`,
  blameIt: 'blame',
}

export const T: Record<Lang, typeof pt> = { pt, en }
