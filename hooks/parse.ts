import type { SessionRow, SessionStatus } from '../types'

/** What one of the desktop app's session files says, before it is a row. */
export type Parsed = {
  id: string
  cliSessionId: string
  title: string
  project: string
  at: number
  isArchived: boolean
  /** False while the person has never had the session on screen. */
  isOpened: boolean
}

/** What the end of a session file says of its last turn. */
export type Tail = {
  /** True while a turn is open. */
  isWorking: boolean
  /** How the last turn ended: `blocked`, `completed`, `review_ready` or empty. */
  category: string
  /** The last turn in a line. */
  summary: string
  /** What the session asks of the person, when it ended on a question. */
  question: string
}

export type Group = { project: string; rows: SessionRow[] }

const ID = /^local_[0-9a-f-]{36}$/

const text = (head: string, key: string): string | undefined => {
  const found = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(head)
  if (found === null) return undefined
  try {
    const value: unknown = JSON.parse(`"${found[1] ?? ''}"`)

    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

const digits = (head: string, key: string): number | undefined => {
  const found = new RegExp(`"${key}":(\\d+)`).exec(head)

  return found === null ? undefined : Number(found[1])
}

const flag = (head: string, key: string): boolean | undefined => {
  const found = new RegExp(`"${key}":(true|false)`).exec(head)

  return found === null ? undefined : found[1] === 'true'
}

/** The folder a session belongs to: a worktree counts as its repository. */
export const projectOf = (cwd: string, originCwd?: string): string =>
  (originCwd === undefined || originCwd === '' ? cwd : originCwd).replace(
    /\/(?:\.claude\/worktrees|\.worktrees)\/.*$/,
    '',
  )

/**
 * Reads a session from the first bytes of its file, where the app writes the
 * fields the pane needs, so a large file is not read whole. Answers
 * `undefined` when any of them is missing: the caller then reads the file.
 */
export const parseHead = (head: string): Parsed | undefined => {
  const id = text(head, 'sessionId')
  const title = text(head, 'title')
  const cwd = text(head, 'cwd')
  const at = digits(head, 'lastActivityAt')
  const isArchived = flag(head, 'isArchived')
  if (
    id === undefined ||
    !ID.test(id) ||
    title === undefined ||
    cwd === undefined ||
    at === undefined ||
    isArchived === undefined
  ) {
    return undefined
  }

  return {
    id,
    cliSessionId: text(head, 'cliSessionId') ?? '',
    title: title === '' ? 'Untitled' : title,
    project: projectOf(cwd, text(head, 'originCwd')),
    at,
    isArchived,
    isOpened: digits(head, 'lastFocusedAt') !== undefined,
  }
}

/** Reads a session from its whole file. */
export const parseWhole = (source: string): Parsed | undefined => {
  let record: unknown
  try {
    record = JSON.parse(source)
  } catch {
    return undefined
  }
  if (typeof record !== 'object' || record === null) return undefined
  const { sessionId, cliSessionId, title, cwd, originCwd, lastActivityAt, lastFocusedAt, isArchived } =
    record as Record<string, unknown>
  if (typeof sessionId !== 'string' || !ID.test(sessionId) || typeof cwd !== 'string') {
    return undefined
  }

  return {
    id: sessionId,
    cliSessionId: typeof cliSessionId === 'string' ? cliSessionId : '',
    title: typeof title === 'string' && title !== '' ? title : 'Untitled',
    project: projectOf(cwd, typeof originCwd === 'string' ? originCwd : undefined),
    at: typeof lastActivityAt === 'number' ? lastActivityAt : 0,
    isArchived: isArchived === true,
    isOpened: typeof lastFocusedAt === 'number',
  }
}

// The JSON object that opens at `text[start]`, its strings and escapes
// honored; undefined where it does not close within `text`.
const objectAt = (text: string, start: number): string | undefined => {
  if (text[start] !== '{') return undefined
  let depth = 0
  let isInString = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (isInString) {
      if (char === '\\') index += 1
      else if (char === '"') isInString = false
    } else if (char === '"') isInString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }

  return undefined
}

/**
 * Reads how a session's last turn stands from the end of its file, where
 * the app writes it: an open turn (`turnOpenAt`) and the summary it kept of
 * the last finished one (`postTurnSummary`). A key inside a quoted text has
 * its quote escaped, so the patterns skip one that follows a backslash.
 */
export const parseTail = (tail: string): Tail => {
  const found: Tail = {
    isWorking: /(?<!\\)"turnOpenAt":\d/.test(tail),
    category: '',
    summary: '',
    question: '',
  }
  const key = /(?<!\\)"postTurnSummary":/.exec(tail)
  const source = key === null ? undefined : objectAt(tail, key.index + key[0].length)
  if (source === undefined) return found
  try {
    const kept = JSON.parse(source) as Record<string, unknown>
    if (typeof kept.status_category === 'string') found.category = kept.status_category
    if (typeof kept.status_detail === 'string') found.summary = kept.status_detail
    if (typeof kept.needs_action === 'string') found.question = kept.needs_action
  } catch {
    // A summary cut by the read: the session lists without one.
  }

  return found
}

/** Where a session stands, from whether it was opened and how its last turn ended. */
export const statusOf = (
  isOpened: boolean,
  tail: Tail,
): { status: SessionStatus; detail: string } => {
  if (tail.isWorking) return { status: 'working', detail: '' }
  if (tail.category === 'blocked') {
    return { status: 'waiting', detail: tail.question === '' ? tail.summary : tail.question }
  }
  if (!isOpened) return { status: 'new', detail: tail.summary }
  if (tail.category === 'review_ready') return { status: 'review', detail: tail.summary }

  return { status: 'done', detail: tail.summary }
}

/** A status and what it is about in one line; empty for a finished session with no summary. */
export const describe = (status: SessionStatus, detail: string): string => {
  const about = detail === '' ? '' : `: ${detail}`
  if (status === 'working') return 'Working'
  if (status === 'waiting') return `Waiting for you${about}`
  if (status === 'review') return `Ready for review${about}`
  if (status === 'new') return `Not opened yet${about}`

  return detail === '' ? '' : `Done${about}`
}

/** How long ago, in one short word: `now`, `5m`, `3h`, `2d`, `6w`. */
export const age = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days}d`

  return `${Math.floor(days / 7)}w`
}

/** A folder's last name, what the app's sidebar heads its group with. */
export const nameOf = (project: string): string =>
  project.split('/').filter(part => part !== '').pop() ?? project

/** Cuts a title to `room` characters, an ellipsis where it was cut. */
export const fit = (title: string, room: number): string =>
  title.length <= room ? title : `${title.slice(0, Math.max(1, room - 1)).trimEnd()}…`

/**
 * Groups rows by project. Given rows newest first, the groups come out in
 * the order of their newest session, each one's rows newest first.
 */
export const byProject = (rows: readonly SessionRow[]): Group[] => {
  const groups = new Map<string, SessionRow[]>()
  for (const row of rows) {
    const list = groups.get(row.project)
    if (list === undefined) groups.set(row.project, [row])
    else list.push(row)
  }

  return [...groups].map(([project, list]) => ({ project, rows: list }))
}
