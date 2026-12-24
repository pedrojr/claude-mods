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
  command: 'Resolve conflitos de merge, rebase ou cherry-pick: aceitar atual, entrada, ambos ou editar',
  title: 'Conflitos',
  opened: 'Painel de conflitos aberto.',
  noRepo: 'Esta pasta não é um repositório git.',
  loading: 'Lendo o repositório…',
  none: 'Nenhum conflito.',
  op: { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' } as Record<string, string>,
  inProgress: (op: string, n: number) => `${op} em andamento · ${n} arquivo${n === 1 ? '' : 's'} em conflito`,
  allResolved: (op: string) => `${op} sem conflitos pendentes.`,
  continue: (op: string) => `▶ Continuar ${op.toLowerCase()}`,
  abort: 'Abortar',
  askAbort: (op: string) => `Abortar o ${op.toLowerCase()}? As alterações dele são descartadas.`,
  yesAbort: 'Abortar',
  no: 'Cancelar',
  current: 'Atual',
  incoming: 'Entrada',
  base: 'Base',
  block: (i: number, n: number, line: number) => `Conflito ${i} de ${n} · linha ${line}`,
  takeOurs: '✓ Atual',
  takeTheirs: '✓ Entrada',
  takeBoth: '✓ Ambos',
  takeBothRev: '✓ Ambos (entrada primeiro)',
  takeBase: '✓ Base',
  edit: '✎ Editar',
  editHint: 'Edite o resultado e tecle Enter para gravar.',
  cancelEdit: 'Cancelar edição',
  allOurs: 'Tudo atual',
  allTheirs: 'Tudo entrada',
  markResolved: '✓ Marcar como resolvido',
  noMarkers: 'Sem marcadores de conflito no arquivo.',
  deletedByThem: 'Excluído na entrada e alterado no atual.',
  deletedByUs: 'Excluído no atual e alterado na entrada.',
  bothDeleted: 'Excluído nos dois lados.',
  keepFile: 'Manter arquivo',
  deleteFile: 'Excluir arquivo',
  resolved: (path: string) => `${path} marcado como resolvido.`,
  continued: (op: string) => `${op} continuado.`,
  aborted: (op: string) => `${op} abortado.`,
  failed: (what: string) => `git falhou: ${what}`,
  chip: (n: number) => `${n} arquivo${n === 1 ? '' : 's'} em conflito`,
  resolve: 'Resolver',
  hide: '×',
  tooBig: 'Arquivo grande demais para o painel; resolva em um editor.',
  changed: 'O arquivo mudou no disco. O painel foi atualizado; escolha de novo.',
  notUtf8: 'O arquivo não está em UTF-8; resolva em um editor para não perder caracteres.',
  askMark: (path: string, n: number) => `${path} ainda tem ${n} conflito${n === 1 ? '' : 's'}. Marcar como resolvido com os marcadores no arquivo?`,
  yesMark: 'Marcar assim mesmo',
}

const en: typeof pt = {
  command: 'Resolve merge, rebase or cherry-pick conflicts: take current, incoming, both, or edit',
  title: 'Conflicts',
  opened: 'Conflicts pane opened.',
  noRepo: 'This folder is not a git repository.',
  loading: 'Reading the repository…',
  none: 'No conflicts.',
  op: { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' },
  inProgress: (op: string, n: number) => `${op} in progress · ${n} file${n === 1 ? '' : 's'} in conflict`,
  allResolved: (op: string) => `${op} has no conflicts left.`,
  continue: (op: string) => `▶ Continue ${op.toLowerCase()}`,
  abort: 'Abort',
  askAbort: (op: string) => `Abort the ${op.toLowerCase()}? Its changes are thrown away.`,
  yesAbort: 'Abort',
  no: 'Cancel',
  current: 'Current',
  incoming: 'Incoming',
  base: 'Base',
  block: (i: number, n: number, line: number) => `Conflict ${i} of ${n} · line ${line}`,
  takeOurs: '✓ Current',
  takeTheirs: '✓ Incoming',
  takeBoth: '✓ Both',
  takeBothRev: '✓ Both (incoming first)',
  takeBase: '✓ Base',
  edit: '✎ Edit',
  editHint: 'Edit the result and press Enter to write it.',
  cancelEdit: 'Cancel edit',
  allOurs: 'All current',
  allTheirs: 'All incoming',
  markResolved: '✓ Mark as resolved',
  noMarkers: 'No conflict markers in the file.',
  deletedByThem: 'Deleted in incoming, changed in current.',
  deletedByUs: 'Deleted in current, changed in incoming.',
  bothDeleted: 'Deleted on both sides.',
  keepFile: 'Keep file',
  deleteFile: 'Delete file',
  resolved: (path: string) => `${path} marked as resolved.`,
  continued: (op: string) => `${op} continued.`,
  aborted: (op: string) => `${op} aborted.`,
  failed: (what: string) => `git failed: ${what}`,
  chip: (n: number) => `${n} file${n === 1 ? '' : 's'} in conflict`,
  resolve: 'Resolve',
  hide: '×',
  tooBig: 'File too large for the pane; resolve it in an editor.',
  changed: 'The file changed on disk. The pane is up to date now; choose again.',
  notUtf8: 'The file is not UTF-8; resolve it in an editor so no character is lost.',
  askMark: (path: string, n: number) => `${path} still has ${n} conflict${n === 1 ? '' : 's'}. Mark it as resolved with the markers in it?`,
  yesMark: 'Mark anyway',
}

export const T: Record<Lang, typeof pt> = { pt, en }
