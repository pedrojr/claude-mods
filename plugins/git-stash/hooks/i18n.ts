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
  command: 'Stash: guarda arquivos escolhidos com um rótulo, lista, aplica e remove stashes',
  title: 'Stash',
  opened: 'Painel de stash aberto.',
  noRepo: 'Esta pasta não é um repositório git.',
  loading: 'Lendo o repositório…',
  newStash: 'Novo stash',
  nothingPending: 'Nenhuma alteração pendente para guardar.',
  label: 'Rótulo do stash (opcional)',
  pickAll: (n: number, of: number) => `Marcar todos (${n}/${of})`,
  keepIndex: 'Manter o que está em staging',
  push: (n: number) => `📦 Guardar ${n} arquivo${n === 1 ? '' : 's'}`,
  pushed: (label: string) => `Stash criado: ${label}`,
  pickSome: 'Marque ao menos um arquivo.',
  stashes: 'Stashes',
  none: 'Nenhum stash.',
  apply: 'Aplicar',
  pop: 'Pop',
  drop: '🗑',
  branch: '⎇ branch',
  branchName: 'Nome da nova branch',
  applied: (ref: string) => `${ref} aplicado.`,
  popped: (ref: string) => `${ref} aplicado e removido.`,
  dropped: (ref: string) => `${ref} removido.`,
  branched: (name: string) => `Branch ${name} criada com o stash.`,
  gone: (what: string) => `O stash "${what}" não existe mais.`,
  conflicts: 'O stash foi aplicado com conflitos. Use /conflicts para resolver; o stash continua na lista.',
  askDrop: (what: string) => `Remover o stash "${what}"? Não dá para desfazer.`,
  askPop: 'Há alterações pendentes nos mesmos arquivos. Aplicar mesmo assim?',
  yes: 'Remover',
  go: 'Aplicar',
  no: 'Cancelar',
  untracked: 'não rastreado',
  noDiff: 'Sem diferenças de texto.',
  cut: 'Diff cortado.',
  failed: (what: string) => `git falhou: ${what}`,
  files: (n: number) => `${n} arquivo${n === 1 ? '' : 's'}`,
}

const en: typeof pt = {
  command: 'Stash: keep picked files under a label, list, apply and drop stashes',
  title: 'Stash',
  opened: 'Stash pane opened.',
  noRepo: 'This folder is not a git repository.',
  loading: 'Reading the repository…',
  newStash: 'New stash',
  nothingPending: 'No pending changes to stash.',
  label: 'Stash label (optional)',
  pickAll: (n: number, of: number) => `Pick all (${n}/${of})`,
  keepIndex: 'Keep what is staged',
  push: (n: number) => `📦 Stash ${n} file${n === 1 ? '' : 's'}`,
  pushed: (label: string) => `Stashed: ${label}`,
  pickSome: 'Pick at least one file.',
  stashes: 'Stashes',
  none: 'No stashes.',
  apply: 'Apply',
  pop: 'Pop',
  drop: '🗑',
  branch: '⎇ branch',
  branchName: 'New branch name',
  applied: (ref: string) => `${ref} applied.`,
  popped: (ref: string) => `${ref} applied and dropped.`,
  dropped: (ref: string) => `${ref} dropped.`,
  branched: (name: string) => `Branch ${name} created from the stash.`,
  gone: (what: string) => `The stash "${what}" is gone.`,
  conflicts: 'The stash applied with conflicts. Use /conflicts to resolve them; the stash stays in the list.',
  askDrop: (what: string) => `Drop the stash "${what}"? This cannot be undone.`,
  askPop: 'There are pending changes in the same files. Apply anyway?',
  yes: 'Drop',
  go: 'Apply',
  no: 'Cancel',
  untracked: 'untracked',
  noDiff: 'No text differences.',
  cut: 'Diff cut short.',
  failed: (what: string) => `git failed: ${what}`,
  files: (n: number) => `${n} file${n === 1 ? '' : 's'}`,
}

export const T: Record<Lang, typeof pt> = { pt, en }
