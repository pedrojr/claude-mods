/** The language of the pane and replies: the operating system's, English when it has no translation. */
export type Lang = 'en' | 'pt'

export type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/** One unmerged file. */
export type ConflictFile = { path: string; xy: string }

export type Snapshot = {
  isLoaded: boolean
  root: string | null
  /** The operation that stopped on conflicts, if one is in progress. */
  op: Operation | null
  files: ConflictFile[]
}

export type ViewState = {
  /** The file shown; the first one when null. */
  selected: string | null
  /** The block being edited by hand, as `<path>#<index>`. */
  editing: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'git-conflicts': {
      lang: Lang
      snapshot: Shaped<Snapshot>
      view: Shaped<ViewState>
      /** The selected file's text as last read, by path. */
      content: Shaped<{ path: string; text: string } | null>
      /** Whether the chip above the prompt was dismissed for the current set of conflicts. */
      dismissed: string
    }
  }
}
