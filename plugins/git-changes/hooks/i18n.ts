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
  command: 'Alterações pendentes (staging e working tree) com diff, stage por trecho e commit',
  title: 'Alterações',
  opened: 'Painel de alterações aberto.',
  noRepo: 'Esta pasta não é um repositório git.',
  loading: 'Lendo o repositório…',
  clean: 'Nenhuma alteração pendente.',
  detached: 'HEAD desanexado',
  staged: 'Staged',
  changes: 'Alterações',
  conflicts: 'Conflitos',
  conflictHint: 'Use /conflicts para resolver.',
  message: 'Mensagem do commit (Enter faz o commit)',
  commit: (n: number) => `✓ Commit (${n})`,
  commitAll: '✓ Commit de tudo',
  noMessage: 'Escreva a mensagem do commit.',
  askCommitAll: 'Nada em staging. Adicionar todas as alterações e fazer o commit?',
  yesAll: 'Adicionar tudo e commitar',
  committed: (line: string) => `Commit feito: ${line}`,
  hooksOff: 'Hooks do repositório não rodam em commits feitos por aqui.',
  stageAll: '+ tudo',
  unstageAll: '− tudo',
  discardAll: '↺ tudo',
  stage: 'Stage',
  unstage: 'Unstage',
  discard: 'Descartar',
  stageHunk: '+ stage do trecho',
  unstageHunk: '− unstage do trecho',
  discardHunk: '↺ descartar trecho',
  askDiscard: (what: string) => `Descartar as alterações de ${what}? Não dá para desfazer.`,
  askDelete: (what: string) => `Excluir ${what}? O arquivo não é rastreado e não vai para a Lixeira.`,
  askDiscardHunk: 'Descartar este trecho? Não dá para desfazer.',
  askDiscardAll: (n: number) => `Descartar as alterações de ${n} arquivos? Arquivos não rastreados são excluídos. Não dá para desfazer.`,
  yes: 'Descartar',
  no: 'Cancelar',
  binary: 'Arquivo binário.',
  noDiff: 'Sem diferenças de texto.',
  cut: 'Diff cortado; abra o arquivo para ver o resto.',
  failed: (what: string) => `git falhou: ${what}`,
  refresh: '↻',
  open: 'abrir',
  hunks: (n: number) => `${n} trecho${n === 1 ? '' : 's'}`,
  status: { M: 'modificado', A: 'adicionado', D: 'excluído', R: 'renomeado', C: 'copiado', T: 'tipo alterado', U: 'conflito', '?': 'não rastreado' } as Record<string, string>,
}

const en: typeof pt = {
  command: 'Pending changes (staging and working tree) with diffs, per-hunk staging and commit',
  title: 'Changes',
  opened: 'Changes pane opened.',
  noRepo: 'This folder is not a git repository.',
  loading: 'Reading the repository…',
  clean: 'No pending changes.',
  detached: 'detached HEAD',
  staged: 'Staged',
  changes: 'Changes',
  conflicts: 'Conflicts',
  conflictHint: 'Use /conflicts to resolve them.',
  message: 'Commit message (Enter commits)',
  commit: (n: number) => `✓ Commit (${n})`,
  commitAll: '✓ Commit all',
  noMessage: 'Write the commit message.',
  askCommitAll: 'Nothing is staged. Stage every change and commit?',
  yesAll: 'Stage all and commit',
  committed: (line: string) => `Committed: ${line}`,
  hooksOff: 'Repository hooks do not run on commits made here.',
  stageAll: '+ all',
  unstageAll: '− all',
  discardAll: '↺ all',
  stage: 'Stage',
  unstage: 'Unstage',
  discard: 'Discard',
  stageHunk: '+ stage hunk',
  unstageHunk: '− unstage hunk',
  discardHunk: '↺ discard hunk',
  askDiscard: (what: string) => `Discard the changes to ${what}? This cannot be undone.`,
  askDelete: (what: string) => `Delete ${what}? It is untracked and does not go to the trash.`,
  askDiscardHunk: 'Discard this hunk? This cannot be undone.',
  askDiscardAll: (n: number) => `Discard the changes to ${n} files? Untracked files are deleted. This cannot be undone.`,
  yes: 'Discard',
  no: 'Cancel',
  binary: 'Binary file.',
  noDiff: 'No text differences.',
  cut: 'Diff cut short; open the file to see the rest.',
  failed: (what: string) => `git failed: ${what}`,
  refresh: '↻',
  open: 'open',
  hunks: (n: number) => `${n} hunk${n === 1 ? '' : 's'}`,
  status: { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'conflict', '?': 'untracked' },
}

export const T: Record<Lang, typeof pt> = { pt, en }
