/** The language of the pane and replies: the operating system's, English when it has no translation. */
export type Lang = 'en' | 'pt'

/** One stash entry. */
export type StashRow = {
  /** `stash@{n}`: changes as stashes come and go. */
  ref: string
  /** The stash commit: stays the same. */
  hash: string
  branch: string
  /** The label given at stash time, or the commit subject it sat on. */
  label: string
  /** True when no label was given. */
  isWip: boolean
  /** Epoch ms. */
  time: number
  /** `2 hours ago`, as git words it. */
  relative: string
}

/** One file a stash holds. */
export type StashFile = {
  path: string
  /** The old path of a rename. */
  orig?: string
  status: string
  isUntracked: boolean
}

/** A pending file that can go into a new stash. */
export type PendingFile = {
  path: string
  /** The old path of a staged rename: stashed along with the new one. */
  orig?: string
  letter: string
  isUntracked: boolean
}

export type Snapshot = {
  isLoaded: boolean
  root: string | null
  pending: PendingFile[]
  stashes: StashRow[]
}

export type ViewState = {
  /** Paths picked for the next stash; null means every pending file. */
  picked: string[] | null
  label: string
  keepIndex: boolean
  /** Stash hashes whose file list is open. */
  open: string[]
  /** `<hash>:<path>` rows whose diff is open. */
  openFiles: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'git-stash': {
      lang: Lang
      snapshot: Shaped<Snapshot>
      view: Shaped<ViewState>
      /** Files per stash hash, read when opened. */
      files: Shaped<Record<string, StashFile[]>>
      /** Raw diff per `<hash>:<path>`. */
      diffs: Shaped<Record<string, string>>
    }
  }
}
