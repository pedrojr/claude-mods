import type { EngineInterface as Engine } from 'claude-code'

export type Lang = 'en' | 'pt'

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


const en = {
  title: 'Sessions',
  opened: 'Sessions pane opened.',
  waits: (reason: string) => `Sessions pane waits: ${reason}`,
  failed: (error: string) => `Sessions pane could not open: ${error}`,
  running: (n: number) => `${n} running`,
  idle: 'idle',
  sessions: (n: number) => `${n} session${n === 1 ? '' : 's'}`,
  agents: (n: number) => `${n} agent${n === 1 ? '' : 's'}`,
  done: (n: number) => `${n} done`,
  main: '← Main',
  moreIdle: (n: number) => `+${n} idle`,
  hideIdle: 'hide idle',
  nothing: 'Nothing running.',
  thisSession: 'this session',
  asked: 'asked',
  sent: 'to',
  answered: 'answered',
  tools: (n: number) => `${n} tool${n === 1 ? '' : 's'}`,
  since: (clock: string) => `since ${clock}`,
  statusDone: 'done',
  statusFailed: 'stopped',
  otherActive: (n: number) => `${n} other session${n === 1 ? '' : 's'} active`,
  agentsRunning: (n: number) => `${n} agent${n === 1 ? '' : 's'} running`,
  chipButton: 'Sessions',
  runsIn: (name: string, where: string, folder: string) => `"${name}" runs in ${where} (${folder}); switch to it there.`,
  command: 'Show the sessions and agents running on this machine, and how they talk; a click opens one',
}

const pt: typeof en = {
  title: 'Sessões',
  opened: 'Painel de sessões aberto.',
  waits: (reason: string) => `O painel de sessões aguarda: ${reason}`,
  failed: (error: string) => `O painel de sessões não abriu: ${error}`,
  running: (n: number) => `${n} rodando`,
  idle: 'ocioso',
  sessions: (n: number) => `${n} sess${n === 1 ? 'ão' : 'ões'}`,
  agents: (n: number) => `${n} agente${n === 1 ? '' : 's'}`,
  done: (n: number) => `${n} concluído${n === 1 ? '' : 's'}`,
  main: '← Principal',
  moreIdle: (n: number) => `+${n} ociosos`,
  hideIdle: 'ocultar ociosos',
  nothing: 'Nada rodando.',
  thisSession: 'esta sessão',
  asked: 'pedido',
  sent: 'para',
  answered: 'resposta',
  tools: (n: number) => `${n} ferramenta${n === 1 ? '' : 's'}`,
  since: (clock: string) => `desde ${clock}`,
  statusDone: 'concluído',
  statusFailed: 'parado',
  otherActive: (n: number) => `${n} outra${n === 1 ? '' : 's'} sess${n === 1 ? 'ão ativa' : 'ões ativas'}`,
  agentsRunning: (n: number) => `${n} agente${n === 1 ? '' : 's'} rodando`,
  chipButton: 'Sessões',
  runsIn: (name: string, where: string, folder: string) => `"${name}" roda em ${where} (${folder}); vá até ela por lá.`,
  command: 'Mostra as sessões e agentes rodando nesta máquina e como se comunicam; um clique abre o chat',
}

export const T: Record<Lang, typeof en> = { en, pt }
