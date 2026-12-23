/** The language of the pane and replies: the operating system's, English when it has no translation. */
export type Lang = 'en' | 'pt'

export type FileRow = {
  path: string
  orig?: string
  /** Index (staged) state, `.` for none. */
  index: string
  /** Working-tree state, `.` for none, `?` for untracked. */
  work: string
  conflict: boolean
}

/** What the last read of the repository found. */
export type Snapshot = {
  /** False until the first read ends. */
  isLoaded: boolean
  /** The repository's top folder; null outside a repository. */
  root: string | null
  branch: string
  ahead: number
  behind: number
  hasUpstream: boolean
  files: FileRow[]
}

/** Which side of a file a row or diff belongs to. */
export type Side = 's' | 'w'

/** What the person opened and typed. */
export type ViewState = {
  /** Expanded rows, as `<side>:<path>`. */
  open: string[]
  /** Folded sections. */
  folded: string[]
  /** The commit message being typed. */
  message: string
}

declare module 'claude-code' {
  interface PluginState {
    'git-changes': {
      lang: Lang
      snapshot: Shaped<Snapshot>
      view: Shaped<ViewState>
      /** Raw diff text per expanded row key. */
      diffs: Shaped<Record<string, string>>
    }
  }
}
