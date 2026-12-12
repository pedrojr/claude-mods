/** The language of the pane and replies: the operating system's, English when it has no translation. */
export type Lang = 'en' | 'pt'

/** The groups the pane shows, in its order. */
export type Group = 'ai' | 'system' | 'browsers' | 'apps' | 'dev'

/** One item of the list, as the pane draws it. */
export type ItemView = {
  id: string
  group: Group
  /** Bytes the scan found. */
  bytes: number
  /** Files the scan found. */
  files: number
  /** After a clean: bytes freed. */
  freed?: number
  /** After a clean: entries that could not be removed (in use, no permission). */
  failed?: number
  /** After a clean: entries left alone because they changed after the scan. */
  changed?: number
}

export type Phase = 'idle' | 'scanning' | 'scanned' | 'cleaning' | 'cleaned'

export type Snapshot = {
  phase: Phase
  /** Items with something to clean, in the pane's order. */
  items: ItemView[]
  /** Items done in the current phase, and how many there are. */
  done: number
  total: number
  /** The item or path being worked on. */
  current: string
  /** Epoch ms the last scan started. */
  scannedAt: number
  /** After a clean: bytes freed in all. */
  freed: number
}

/** What the person chose, kept across sessions. */
export type Prefs = {
  /** AI sessions unused for more days than this are removed (1 to 365). */
  days: number
  /** Boxes the person changed, by item id. Items not here use their default. */
  selection: Record<string, boolean>
}

declare module 'claude-code' {
  interface PluginState {
    'disk-clean': {
      snapshot: Shaped<Snapshot>
      prefs: Shaped<Prefs>
      /** The operating system's language, read when the session starts. */
      lang: Lang
    }
  }
}
