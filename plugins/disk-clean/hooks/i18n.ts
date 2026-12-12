import type { EngineInterface as Engine } from 'claude-code'

import type { Group, Lang } from '../types'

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
  command: 'Libera espaço em disco: sessões de IA antigas, temporários e caches',
  title: 'Limpeza de disco',
  groups: {
    ai: 'Sessões de IA',
    system: 'Sistema',
    browsers: 'Navegadores',
    apps: 'Aplicativos',
    dev: 'Ferramentas de desenvolvimento',
  } as Record<Group, string>,
  idle: 'Nada analisado ainda.',
  scanning: (done: number, total: number, what: string) => `Analisando ${done}/${total} · ${what}`,
  cleaning: (done: number, total: number) => `Excluindo ${done}/${total} arquivos`,
  scanned: (total: string, count: number, checked: string) => `${total} em ${count} itens · ${checked} marcados`,
  cleaned: (freed: string) => `Liberado: ${freed}`,
  nothing: 'Nada para limpar.',
  rescan: '↻ Analisar',
  days: (n: number) => `🕑 ${n} dias`,
  fewer: '−',
  more: '+',
  details: 'Detalhes',
  hideDetails: 'Ocultar detalhes',
  checkAll: (n: number, of: number) => `Marcar todos (${n}/${of})`,
  clean: (size: string) => `🗑 Excluir marcados (${size})`,
  freedRow: (freed: string) => `liberou ${freed}`,
  failed: (n: number) => `${n} em uso ou bloqueados`,
  changed: (n: number) => `${n} alterados após a análise`,
  confirm: (size: string, count: number) => `Excluir ${size} em ${count} itens? Os arquivos não vão para a Lixeira.`,
  yes: 'Excluir',
  no: 'Cancelar',
  cancelled: 'Exclusão cancelada.',
  stale: 'A análise ficou para trás (o mod recarregou). Analise de novo.',
  opened: 'Painel de limpeza aberto.',
  usage: 'Uso: /clean, /clean <dias> (1 a 365) ou /clean run para excluir os itens marcados.',
  daysSet: (n: number) => `Sessões de IA com mais de ${n} dias.`,
  report: (lines: string[], total: string, checked: string) =>
    [`Encontrado: ${total}. Marcado: ${checked}.`, ...lines, '', 'Rode /clean run para excluir os itens marcados.'].join('\n'),
  done: (freed: string, failed: number, changed: number) =>
    `Liberado: ${freed}.${failed ? ` ${failed} em uso ou bloqueados.` : ''}${changed ? ` ${changed} alterados após a análise.` : ''}`,
  busy: 'Uma análise ou exclusão já está em andamento.',
}

const en: typeof pt = {
  command: 'Frees disk space: old AI sessions, temporary files and caches',
  title: 'Disk cleanup',
  groups: {
    ai: 'AI sessions',
    system: 'System',
    browsers: 'Browsers',
    apps: 'Apps',
    dev: 'Developer tools',
  },
  idle: 'Nothing scanned yet.',
  scanning: (done, total, what) => `Scanning ${done}/${total} · ${what}`,
  cleaning: (done, total) => `Deleting ${done}/${total} files`,
  scanned: (total, count, checked) => `${total} in ${count} items · ${checked} checked`,
  cleaned: freed => `Freed: ${freed}`,
  nothing: 'Nothing to clean.',
  rescan: '↻ Scan',
  days: n => `🕑 ${n} days`,
  fewer: '−',
  more: '+',
  details: 'Details',
  hideDetails: 'Hide details',
  checkAll: (n, of) => `Check all (${n}/${of})`,
  clean: size => `🗑 Delete checked (${size})`,
  freedRow: freed => `freed ${freed}`,
  failed: n => `${n} in use or locked`,
  changed: n => `${n} changed after the scan`,
  confirm: (size, count) => `Delete ${size} in ${count} items? Files do not go to the Recycle Bin.`,
  yes: 'Delete',
  no: 'Cancel',
  cancelled: 'Delete cancelled.',
  stale: 'The scan is out of date (the mod reloaded). Scan again.',
  opened: 'Cleanup pane opened.',
  usage: 'Usage: /clean, /clean <days> (1 to 365) or /clean run to delete the checked items.',
  daysSet: n => `AI sessions older than ${n} days.`,
  report: (lines, total, checked) => [`Found: ${total}. Checked: ${checked}.`, ...lines, '', 'Run /clean run to delete the checked items.'].join('\n'),
  done: (freed, failed, changed) =>
    `Freed: ${freed}.${failed ? ` ${failed} in use or locked.` : ''}${changed ? ` ${changed} changed after the scan.` : ''}`,
  busy: 'A scan or delete is already running.',
}

export const T: Record<Lang, typeof pt> = { pt, en }
