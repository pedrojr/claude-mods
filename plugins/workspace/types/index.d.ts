// ---- Agents ----

/** One agent or subagent as the pane draws it. */
export type AgentView = {
  /** The agent id: the suffix of `subagents/agent-<id>.jsonl`, and `$.agent.list()`'s id. */
  id: string
  label: string
  type: string
  /** True while it runs. */
  active: boolean
  /** Epoch ms of its transcript's last write. */
  lastAt: number
  /** Its last tool call, reply or prompt; null when unknown. */
  lastLine: string | null
  /** The agent that spawned it, when known (this session's agents only). */
  parentId: string | null
  /** `running`, `done`, or `failed` (failed or stopped). */
  status: 'running' | 'done' | 'failed'
  /** The model it runs on, without the `claude-` prefix; null when unknown. */
  model: string | null
  /** The prompt its parent sent it. */
  prompt: string | null
  /** The first line of its last reply: what it hands back once done. */
  result: string | null
  /** Tool calls made so far. */
  tools: number
  /** Its last few tool calls, oldest first. */
  recent: string[]
  /** Messages it sent to other agents. */
  messages: { to: string; text: string }[]
  /** Epoch ms of its first and last transcript lines; 0 when unknown. */
  startedAt: number
  endedAt: number
}

/** One Claude Code session on this machine, with its agents. */
export type SessionView = {
  sessionId: string
  /** The desktop app's id (`local_<uuid>`), which its deep link opens; null outside the app. */
  hostSessionId: string | null
  name: string
  cwd: string
  /** Where it runs: `desktop`, `CLI`, `VS Code`, ... */
  entrypoint: string
  /** True for the session this pane is drawn in. */
  isSelf: boolean
  /** True while a turn runs. */
  active: boolean
  lastAt: number
  lastLine: string | null
  agents: AgentView[]
}

export type AgentsSnapshot = {
  /** Sessions with something active or a prompt cache still warm, the most recent first. */
  sessions: SessionView[]
  /** `$.clock.now()` at the last refresh. */
  now: number
}

// ---- The pane ----

export type PaneState = {
  /** True while the pane is drawn on a surface. */
  isOpen: boolean
  /** True once the person closed it; it then opens only when they ask. */
  closedByPerson: boolean
  /** True when the list also shows idle sessions and agents (warm cache, nothing running). */
  showIdle: boolean
  /** Agents whose detail lines the person opened (true) or closed (false); others follow their status. */
  details: Record<string, boolean>
}

declare module 'claude-code' {
  interface PluginState {
    workspace: {
      agents: Shaped<AgentsSnapshot>
      pane: Shaped<PaneState>
      lang: 'en' | 'pt'
    }
  }
}
