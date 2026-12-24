/** The language of the pane and replies: the operating system's, English when it has no translation. */
export type Lang = 'en' | 'pt'

export type Commit = {
  hash: string
  short: string
  author: string
  /** Epoch ms of the author date. */
  time: number
  relative: string
  subject: string
  /** Branch and tag names pointing here (`HEAD -> main, origin/main`). */
  refs: string
  /** `--graph` glyphs drawn before the commit; empty without a graph. */
  graph: string
  /** Graph-only lines drawn after it. */
  graphAfter: string[]
}

export type CommitFile = {
  status: string
  path: string
  /** The old path of a rename or copy. */
  orig?: string
}

/** A run of lines blame gives to one commit. */
export type BlameChunk = {
  hash: string
  short: string
  author: string
  time: number
  summary: string
  /** 1-based line of the first line. */
  start: number
  lines: string[]
}

export type Mode = 'log' | 'blame' | 'lines'

export type Target = {
  /** Repository-relative path; null for the whole repository. */
  path: string | null
  mode: Mode
  /** Line range for the `lines` mode, as typed. */
  range: string
  /** Blame page, 0-based. */
  page: number
}

export type Snapshot = {
  isLoaded: boolean
  root: string | null
  /** Lines of the file, for blame pages. */
  total: number
  log: Commit[]
  blame: BlameChunk[]
  lineLog: { commit: Commit; diff: string }[]
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'git-history': {
      lang: Lang
      target: Shaped<Target>
      snapshot: Shaped<Snapshot>
      /** The last files Claude read or edited, most recent first, repository-relative. */
      recent: Shaped<string[]>
      /** Opened commits, by hash: message and files. */
      details: Shaped<Record<string, { body: string; files: CommitFile[] }>>
      /** Open rows: commit hashes and `<hash>:<path>` file diffs. */
      open: Shaped<string[]>
      /** Raw diffs per `<hash>:<path>`. */
      diffs: Shaped<Record<string, string>>
    }
  }
}
