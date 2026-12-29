/**
 * Where a session stands, as far as the app's files say:
 * `working` while a turn runs, `waiting` when its last turn ended on a
 * question for the person, `review` when it ended with work to look at,
 * `new` when the session was never opened, `done` otherwise.
 */
export type SessionStatus = 'working' | 'waiting' | 'review' | 'new' | 'done'

/** One desktop-app session, as the pane lists it. */
export type SessionRow = {
  /** The app's id for the session: `local_<uuid>`, what its link opens. */
  id: string
  title: string
  /** The folder the session belongs to, a worktree folded into its repository. */
  project: string
  /** Last activity, milliseconds since the epoch. */
  at: number
  /** True for the session the pane is drawn in. */
  isCurrent: boolean
  status: SessionStatus
  /** What the status is about: the open question, or the last turn's summary. */
  detail: string
}

export type PaneView = 'recent' | 'projects'

declare module 'claude-code' {
  interface PluginState {
    'recent-sessions': {
      rows: Shaped<SessionRow[]>
      view: PaneView
      /** The lists showing all their rows: a project folder, or `*recent`. */
      expanded: string[]
      /** Why the list could not be read; empty when it was. */
      note: string
    }
  }
}
