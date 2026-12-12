// What is cleaned, ported from wclear's rules.rs. Only caches, temporary files,
// logs, crash dumps and old AI sessions are taken. Cookies, history, passwords
// and documents are never touched.

import type { Group } from '../types'
import { DAY, dirs, files, filesDeep, pruneOnly, tree, treeAged } from './engine'
import type { Spec } from './engine'

/** A text in each language. */
export type Words = { pt: string; en: string }
const w = (pt: string, en: string = pt): Words => ({ pt, en })

export type Item = {
  id: string
  group: Group
  label: Words
  detail: Words
  /** Checked when the person never changed it. */
  on: boolean
  specs: Spec[]
}

/** Known folders, read from the environment. Forward slashes; no trailing slash. */
export type Places = {
  home: string
  local: string
  roaming: string
  windir: string
  programdata: string
  sysdrive: string
  temp: string
}

/** Folders never walked as a whole, even when a rule asks. */
export function protectedRoots(p: Places): string[] {
  const roots = [p.windir, `${p.windir}/System32`, `${p.windir}/SysWOW64`, p.home, p.roaming, p.local, p.programdata, p.sysdrive]
  for (const sub of ['Documents', 'Desktop', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive', 'AppData', '.claude', '.codex', '.gemini', '.copilot', '.cursor']) {
    roots.push(`${p.home}/${sub}`)
  }
  return roots
}

/** Cache folders of Chromium and Electron profiles. */
const CHROMIUM_CACHES = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Media Cache',
  'Service Worker/CacheStorage',
  'Service Worker/ScriptCache',
]
/** Cache folders next to the profiles. */
const CHROMIUM_SHARED = ['ShaderCache', 'GrShaderCache', 'GraphiteDawnCache', 'Crashpad/reports']
const PROFILES = ['Default', 'Profile *', 'Guest Profile', 'System Profile']

function chromium(userData: string): Spec[] {
  const specs: Spec[] = []
  for (const profile of PROFILES) for (const cache of CHROMIUM_CACHES) specs.push(tree(`${userData}/${profile}/${cache}`))
  for (const shared of CHROMIUM_SHARED) specs.push(tree(`${userData}/${shared}`))
  return specs
}

/** An Electron app keeps one profile in its own data folder. */
function electron(root: string): Spec[] {
  return [
    ...CHROMIUM_CACHES.map(c => tree(`${root}/${c}`)),
    ...CHROMIUM_SHARED.map(c => tree(`${root}/${c}`)),
    treeAged(`${root}/logs`, 7 * DAY),
  ]
}

/** AI assistant sessions untouched for `days` days. */
export function ai(p: Places, days: number): Item[] {
  const age = days * DAY
  const h = p.home
  const claude = `${h}/.claude`
  const copilot = `${h}/.copilot`
  const label = (name: string): Words => w(`${name}: sessões com mais de ${days} dias`, `${name}: sessions older than ${days} days`)
  const detail = (pt: string, en: string = pt): Words =>
    w(`${pt} (sem uso há mais de ${days} dias)`, `${en} (unused for more than ${days} days)`)
  // Editors built on VS Code, each with its own settings folder.
  const editors = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf', 'Kiro', 'Trae'].map(e => `${p.roaming}/${e}/User`)
  const agentExtensions = ['saoudrizwan.claude-dev', 'rooveterinaryinc.roo-cline', 'kilocode.kilo-code']
  return [
    {
      id: 'ai.claude-code',
      group: 'ai',
      label: label('Claude Code'),
      detail: detail(
        '~/.claude: projects/*/<sessão>.jsonl e pastas da sessão, file-history, session-env, todos, shell-snapshots, debug, paste-cache; scratchpads em %TEMP%/claude. A pasta memory é mantida',
        '~/.claude: projects/*/<session>.jsonl and session folders, file-history, session-env, todos, shell-snapshots, debug, paste-cache; scratchpads in %TEMP%/claude. The memory folder is kept',
      ),
      on: true,
      specs: [
        files(`${claude}/projects/*`, ['*.jsonl'], age),
        dirs(`${claude}/projects/*`, 'uuid', age),
        dirs(`${claude}/file-history`, 'uuid', age),
        dirs(`${claude}/session-env`, 'uuid', age),
        treeAged(`${claude}/todos`, age),
        treeAged(`${claude}/shell-snapshots`, age),
        treeAged(`${claude}/debug`, age),
        treeAged(`${claude}/paste-cache`, age),
        dirs(`${p.temp}/claude/*`, 'uuid', age),
        pruneOnly(`${claude}/projects`),
      ],
    },
    {
      id: 'ai.claude-desktop',
      group: 'ai',
      label: label('Claude (app)'),
      detail: detail(
        '%LOCALAPPDATA%/Claude-Data/*/scratch-workspaces: pastas de rascunho das sessões do app',
        '%LOCALAPPDATA%/Claude-Data/*/scratch-workspaces: the app sessions\' scratch folders',
      ),
      on: true,
      specs: [dirs(`${p.local}/Claude-Data/*/scratch-workspaces/*/*`, '*', age)],
    },
    {
      id: 'ai.codex',
      group: 'ai',
      label: label('Codex'),
      detail: detail('~/.codex/sessions, archived_sessions, log'),
      on: true,
      specs: [treeAged(`${h}/.codex/sessions`, age), treeAged(`${h}/.codex/archived_sessions`, age), treeAged(`${h}/.codex/log`, age)],
    },
    {
      id: 'ai.gemini',
      group: 'ai',
      label: label('Gemini CLI'),
      detail: detail('~/.gemini/tmp'),
      on: true,
      specs: [treeAged(`${h}/.gemini/tmp`, age)],
    },
    {
      id: 'ai.qwen',
      group: 'ai',
      label: label('Qwen Code'),
      detail: detail('~/.qwen/tmp'),
      on: true,
      specs: [treeAged(`${h}/.qwen/tmp`, age)],
    },
    {
      id: 'ai.copilot-cli',
      group: 'ai',
      label: label('GitHub Copilot CLI'),
      detail: detail('~/.copilot/session-state, logs. Sessões abertas são puladas', '~/.copilot/session-state, logs. Open sessions are skipped'),
      on: true,
      specs: [
        dirs(`${copilot}/session-state`, '*', age, ['inuse.*.lock']),
        files(`${copilot}/session-state`, ['*.jsonl'], age),
        treeAged(`${copilot}/logs`, age),
      ],
    },
    {
      id: 'ai.vscode-chat',
      group: 'ai',
      label: label('VS Code Chat'),
      detail: detail(
        '%APPDATA%/Code, Code - Insiders, VSCodium: workspaceStorage/*/chatSessions, chatEditingSessions',
      ),
      on: true,
      specs: editors.slice(0, 3).flatMap(u => [
        files(`${u}/workspaceStorage/*/chatSessions`, ['*.json', '*.jsonl'], age),
        files(`${u}/globalStorage/emptyWindowChatSessions`, ['*.json', '*.jsonl'], age),
        dirs(`${u}/workspaceStorage/*/chatEditingSessions`, '*', age),
      ]),
    },
    {
      id: 'ai.cursor',
      group: 'ai',
      label: label('Cursor'),
      detail: detail('~/.cursor/chats, ~/.cursor/projects/*/agent-transcripts'),
      on: true,
      specs: [treeAged(`${h}/.cursor/chats`, age), treeAged(`${h}/.cursor/projects/*/agent-transcripts`, age)],
    },
    {
      id: 'ai.windsurf',
      group: 'ai',
      label: label('Windsurf'),
      detail: detail('~/.codeium/windsurf/cascade, windsurf-next/cascade'),
      on: true,
      specs: [files(`${h}/.codeium/windsurf/cascade`, ['*.pb'], age), files(`${h}/.codeium/windsurf-next/cascade`, ['*.pb'], age)],
    },
    {
      id: 'ai.cline',
      group: 'ai',
      label: label('Cline, Roo Code, Kilo Code'),
      detail: detail(
        'globalStorage/<extensão>/tasks no VS Code, Cursor, Windsurf, Kiro e Trae. A tarefa some do histórico da extensão',
        'globalStorage/<extension>/tasks in VS Code, Cursor, Windsurf, Kiro and Trae. The task leaves the extension\'s history',
      ),
      on: true,
      specs: editors.flatMap(u => agentExtensions.map(x => dirs(`${u}/globalStorage/${x}/tasks`, '*', age))),
    },
    {
      id: 'ai.continue',
      group: 'ai',
      label: label('Continue'),
      detail: detail('~/.continue/sessions'),
      on: true,
      specs: [files(`${h}/.continue/sessions`, ['*.json'], age, ['sessions.json'])],
    },
    {
      id: 'ai.opencode',
      group: 'ai',
      label: label('OpenCode'),
      detail: detail('~/.local/share/opencode: storage/session, message, part, session_diff; log'),
      on: true,
      specs: [
        ...['session', 'message', 'part', 'session_diff'].map(d => treeAged(`${h}/.local/share/opencode/storage/${d}`, age)),
        treeAged(`${h}/.local/share/opencode/log`, age),
      ],
    },
    {
      id: 'ai.goose',
      group: 'ai',
      label: label('Goose'),
      detail: detail('%APPDATA%/Block/goose/data/sessions, ~/.local/share/goose/sessions'),
      on: true,
      specs: [files(`${p.roaming}/Block/goose/data/sessions`, ['*.jsonl'], age), files(`${h}/.local/share/goose/sessions`, ['*.jsonl'], age)],
    },
    {
      id: 'ai.factory',
      group: 'ai',
      label: label('Factory Droid'),
      detail: detail('~/.factory/sessions'),
      on: true,
      specs: [treeAged(`${h}/.factory/sessions`, age)],
    },
  ]
}

/** System items that Windows Disk Cleanup does not cover. */
export function system(p: Places): Item[] {
  const win = p.windir
  const admin = w(' Precisa de administrador.', ' Needs administrator rights.')
  return [
    {
      id: 'system.temp',
      group: 'system',
      label: w('Arquivos temporários com mais de 1 dia', 'Temporary files older than 1 day'),
      detail: w('%TEMP%. A pasta claude fica com as sessões de IA', '%TEMP%. The claude folder is left to AI sessions'),
      on: true,
      specs: [treeAged(p.temp, DAY, ['claude'])],
    },
    {
      id: 'system.windows-temp',
      group: 'system',
      label: w('Temporários do Windows com mais de 1 dia', 'Windows temporary files older than 1 day'),
      detail: w(`Windows/Temp, Windows/SystemTemp.${admin.pt}`, `Windows/Temp, Windows/SystemTemp.${admin.en}`),
      on: false,
      specs: [treeAged(`${win}/Temp`, DAY), treeAged(`${win}/SystemTemp`, DAY)],
    },
    {
      id: 'system.crash-dumps',
      group: 'system',
      label: w('Despejos de memória de programas', 'Program crash dumps'),
      detail: w('%LOCALAPPDATA%/CrashDumps, TaskManager/LiveKernelDumps'),
      on: true,
      specs: [files(`${p.local}/CrashDumps`, ['*.dmp']), filesDeep(`${p.local}/Microsoft/Windows/TaskManager/LiveKernelDumps`, ['*.dmp'])],
    },
    {
      id: 'system.wer-user',
      group: 'system',
      label: w('Relatórios de erro do usuário', 'User error reports'),
      detail: w('%LOCALAPPDATA%/Microsoft/Windows/WER'),
      on: true,
      specs: ['ReportArchive', 'ReportQueue', 'Temp'].map(d => tree(`${p.local}/Microsoft/Windows/WER/${d}`)),
    },
    {
      id: 'system.logs',
      group: 'system',
      label: w('Logs do Windows com mais de 7 dias', 'Windows logs older than 7 days'),
      detail: w(`Windows/*.log, Logs, System32/LogFiles, Debug, SoftwareDistribution/*.log.${admin.pt}`, `Windows/*.log, Logs, System32/LogFiles, Debug, SoftwareDistribution/*.log.${admin.en}`),
      on: false,
      specs: [
        files(win, ['*.log'], 7 * DAY),
        filesDeep(`${win}/Logs`, [], 7 * DAY),
        filesDeep(`${win}/System32/LogFiles`, [], 7 * DAY),
        files(`${win}/Debug`, ['*.log'], 7 * DAY),
        files(`${win}/SoftwareDistribution`, ['*.log'], 7 * DAY),
      ],
    },
    {
      id: 'system.cryptnet',
      group: 'system',
      label: w('Cache de certificados baixados', 'Downloaded certificate cache'),
      detail: w('%USERPROFILE%/AppData/LocalLow/Microsoft/CryptnetUrlCache'),
      on: true,
      specs: [tree(`${p.home}/AppData/LocalLow/Microsoft/CryptnetUrlCache`)],
    },
    {
      id: 'system.shell-temp',
      group: 'system',
      label: w('Temporários da interface do Windows', 'Windows shell temporary files'),
      detail: w('%LOCALAPPDATA%/Packages/MicrosoftWindows.Client.CBS_cw5n1h2txyewy/TempState'),
      on: true,
      specs: [tree(`${p.local}/Packages/MicrosoftWindows.Client.CBS_cw5n1h2txyewy/TempState`)],
    },
    {
      id: 'system.store-temp',
      group: 'system',
      label: w('Temporários de apps da Microsoft Store', 'Microsoft Store app temporary files'),
      detail: w('Packages/*/TempState e AC/Temp, arquivos com mais de 7 dias', 'Packages/*/TempState and AC/Temp, files older than 7 days'),
      on: true,
      specs: [treeAged(`${p.local}/Packages/*/TempState`, 7 * DAY), treeAged(`${p.local}/Packages/*/AC/Temp`, 7 * DAY)],
    },
    {
      id: 'system.notifications',
      group: 'system',
      label: w('Imagens de notificações', 'Notification images'),
      detail: w('%LOCALAPPDATA%/Microsoft/Windows/Notifications/wpnidm'),
      on: true,
      specs: [files(`${p.local}/Microsoft/Windows/Notifications/wpnidm`, ['*.jpg', '*.png'])],
    },
    {
      id: 'system.driver-installers',
      group: 'system',
      label: w('Instaladores de driver de vídeo extraídos', 'Extracted graphics driver installers'),
      detail: w('C:/NVIDIA, C:/AMD'),
      on: true,
      specs: [tree(`${p.sysdrive}/NVIDIA`), tree(`${p.sysdrive}/AMD`)],
    },
    {
      id: 'system.gpu-shaders',
      group: 'system',
      label: w('Cache de shaders da placa de vídeo', 'Graphics card shader cache'),
      detail: w(
        'NVIDIA, AMD e Intel. Jogos ficam mais lentos na primeira abertura depois de limpar',
        'NVIDIA, AMD and Intel. Games load slower the first time after cleaning',
      ),
      on: false,
      specs: ['NVIDIA/DXCache', 'NVIDIA/GLCache', 'AMD/DxCache', 'AMD/DxcCache', 'AMD/GLCache', 'AMD/VkCache', 'Intel/ShaderCache'].map(d =>
        tree(`${p.local}/${d}`),
      ),
    },
  ]
}

/** Browser caches. Cookies, history and passwords stay. */
export function browsers(p: Places): Item[] {
  const l = p.local
  const cacheOnly = w('só cache', 'cache only')
  const chromiumBrowsers: [string, string, string][] = [
    ['browser.chrome', 'Google Chrome', `${l}/Google/Chrome/User Data`],
    ['browser.edge', 'Microsoft Edge', `${l}/Microsoft/Edge/User Data`],
    ['browser.brave', 'Brave', `${l}/BraveSoftware/Brave-Browser/User Data`],
    ['browser.vivaldi', 'Vivaldi', `${l}/Vivaldi/User Data`],
    ['browser.chromium', 'Chromium', `${l}/Chromium/User Data`],
  ]
  const out: Item[] = chromiumBrowsers.map(([id, name, dir]) => ({
    id,
    group: 'browsers',
    label: w(`${name}: cache`),
    detail: w(`${dir} (${cacheOnly.pt})`, `${dir} (${cacheOnly.en})`),
    on: true,
    specs: chromium(dir),
  }))
  const operas: [string, string, string][] = [
    ['browser.opera', 'Opera', 'Opera Stable'],
    ['browser.opera-gx', 'Opera GX', 'Opera GX Stable'],
  ]
  for (const [id, name, folder] of operas) {
    out.push({
      id,
      group: 'browsers',
      label: w(`${name}: cache`),
      detail: w(`Opera Software/${folder}`),
      on: true,
      specs: [...electron(`${p.roaming}/Opera Software/${folder}`), ...electron(`${l}/Opera Software/${folder}`)],
    })
  }
  const ff = `${l}/Mozilla/Firefox/Profiles/*`
  out.push({
    id: 'browser.firefox',
    group: 'browsers',
    label: w('Firefox: cache'),
    detail: w('%LOCALAPPDATA%/Mozilla/Firefox/Profiles/*/cache2, startupCache, thumbnails'),
    on: true,
    specs: ['cache2', 'startupCache', 'thumbnails', 'jumpListCache', 'OfflineCache'].map(d => tree(`${ff}/${d}`)),
  })
  return out
}

/** Caches of desktop apps. */
export function apps(p: Places): Item[] {
  const r = p.roaming
  const l = p.local
  const label = (name: string): Words => w(`${name}: cache e logs`, `${name}: cache and logs`)
  const electronApps: [string, string, string[]][] = [
    ['app.claude', 'Claude', [`${r}/Claude`, `${l}/Claude-Data/*`, `${l}/Packages/Claude_*/LocalCache/Roaming/Claude`]],
    ['app.cursor', 'Cursor', [`${r}/Cursor`]],
    ['app.windsurf', 'Windsurf', [`${r}/Windsurf`]],
    ['app.discord', 'Discord', [`${r}/discord`]],
    ['app.slack', 'Slack', [`${r}/Slack`]],
    ['app.teams-classic', 'Microsoft Teams (classic)', [`${r}/Microsoft/Teams`]],
    ['app.notion', 'Notion', [`${r}/Notion`]],
    ['app.postman', 'Postman', [`${r}/Postman`]],
    ['app.obsidian', 'Obsidian', [`${r}/obsidian`]],
    ['app.whatsapp', 'WhatsApp', [`${l}/Packages/5319275A.WhatsAppDesktop_*/LocalCache/EBWebView`]],
  ]
  const out: Item[] = electronApps.map(([id, name, roots]) => ({
    id,
    group: 'apps',
    label: label(name),
    detail: w(roots.join('; ')),
    on: true,
    specs: roots.flatMap(root => [...electron(root), ...chromium(root)]),
  }))
  const cursor = out.find(i => i.id === 'app.cursor')
  cursor?.specs.push(tree(`${r}/Cursor/CachedData`), tree(`${r}/Cursor/CachedExtensionVSIXs`))
  const code = `${r}/Code`
  out.push(
    {
      id: 'app.vscode',
      group: 'apps',
      label: label('Visual Studio Code'),
      detail: w('%APPDATA%/Code (Cache, CachedData, CachedExtensionVSIXs, logs), vscode-cpptools/ipch'),
      on: true,
      specs: [...electron(code), tree(`${code}/CachedData`), tree(`${code}/CachedExtensionVSIXs`), tree(`${l}/Microsoft/vscode-cpptools/ipch`)],
    },
    {
      id: 'app.teams',
      group: 'apps',
      label: label('Microsoft Teams'),
      detail: w('%LOCALAPPDATA%/Packages/MSTeams_8wekyb3d8bbwe/.../EBWebView'),
      on: true,
      specs: chromium(`${l}/Packages/MSTeams_8wekyb3d8bbwe/LocalCache/Microsoft/MSTeams/EBWebView`),
    },
    {
      id: 'app.spotify',
      group: 'apps',
      label: w('Spotify: cache de músicas', 'Spotify: music cache'),
      detail: w('%LOCALAPPDATA%/Spotify/Data'),
      on: true,
      specs: [tree(`${l}/Spotify/Data`)],
    },
    {
      id: 'app.steam',
      group: 'apps',
      label: w('Steam: cache de páginas', 'Steam: web page cache'),
      detail: w('%LOCALAPPDATA%/Steam/htmlcache'),
      on: true,
      specs: [tree(`${l}/Steam/htmlcache`)],
    },
  )
  return out
}

/** Package caches of developer tools. Off by default: they are downloaded again on the next build. */
export function dev(p: Places): Item[] {
  const l = p.local
  const h = p.home
  const tools: [string, string, string[]][] = [
    ['dev.npm', 'npm', [`${l}/npm-cache/_cacache`]],
    ['dev.yarn', 'Yarn', [`${l}/Yarn/Cache`]],
    ['dev.pnpm', 'pnpm', [`${l}/pnpm-cache`]],
    ['dev.bun', 'Bun', [`${h}/.bun/install/cache`]],
    ['dev.pip', 'pip', [`${l}/pip/cache`]],
    ['dev.uv', 'uv', [`${l}/uv/cache`]],
    ['dev.nuget', 'NuGet', [`${l}/NuGet/v3-cache`, `${l}/NuGet/Cache`, `${l}/NuGet/plugins-cache`]],
    ['dev.go', 'Go', [`${l}/go-build`]],
    ['dev.cargo', 'Cargo', [`${h}/.cargo/registry/cache`]],
    ['dev.gradle', 'Gradle', [`${h}/.gradle/caches`]],
    ['dev.typescript', 'TypeScript', [`${l}/Microsoft/TypeScript`]],
  ]
  const out: Item[] = tools.map(([id, name, folders]) => ({
    id,
    group: 'dev',
    label: w(`${name}: cache de pacotes`, `${name}: package cache`),
    detail: w(`${folders.join('; ')}. Baixado de novo no próximo uso`, `${folders.join('; ')}. Downloaded again on next use`),
    on: false,
    specs: folders.map(f => tree(f)),
  }))
  out.push({
    id: 'dev.jetbrains-logs',
    group: 'dev',
    label: w('JetBrains: logs com mais de 7 dias', 'JetBrains: logs older than 7 days'),
    detail: w('%LOCALAPPDATA%/JetBrains/*/log'),
    on: false,
    specs: [treeAged(`${l}/JetBrains/*/log`, 7 * DAY)],
  })
  return out
}

export const GROUPS: readonly Group[] = ['ai', 'system', 'browsers', 'apps', 'dev']

/** Every item, AI sessions first so the files they share with %TEMP% count as theirs. */
export function allItems(p: Places, days: number): Item[] {
  return [...ai(p, days), ...system(p), ...browsers(p), ...apps(p), ...dev(p)]
}

export const isChecked = (item: Pick<Item, 'id' | 'on'>, selection: Record<string, boolean>): boolean => selection[item.id] ?? item.on

export const clampDays = (n: number): number => Math.min(365, Math.max(1, Math.round(Number.isFinite(n) ? n : 15)))

/** `1.2 GB`, `340 MB`, `12 KB`. */
export function bytesText(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u += 1
  }
  return `${u === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`
}
