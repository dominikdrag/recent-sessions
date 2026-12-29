import type { ClientModule } from 'claude-code'

import type { SessionRow, SessionStatus } from '../types'
import { age, byProject, describe, fit, nameOf } from './parse'

// The floating switcher: a chip that stands above the message box and opens
// into a list of sessions. It runs on the drawing thread with no `$`: it
// keeps what is open and hovered itself, and posts to the hooks module when
// a session is picked. Every line it draws is one row of `columns` cells, so
// the pointer's row and column say which part it is on.

export type SwitcherProps = {
  rows: SessionRow[]
  now: number
  /** Rows one page of a list holds, where the card has room for them. */
  pageSize: number
  /** Lines the card may take, its header included. */
  maxRows: number
  /** Cells the open card is wide. */
  columns: number
}

/** What the switcher posts: a session picked, or the card opened. */
export type SwitcherPost = { type: 'open'; id: string } | { type: 'opened' }

type View = 'recent' | 'projects'

type State = {
  isOpen: boolean
  view: View
  /** The project whose sessions are listed; null on the list of projects. */
  project: string | null
  /** The first row shown of the list in view: a multiple of its page. */
  offset: number
  hoverLine: number
  hoverPart: number
}

type Act =
  | { kind: 'toggle' }
  | { kind: 'view'; view: View }
  | { kind: 'project'; project: string | null }
  | { kind: 'page'; offset: number }
  | { kind: 'open'; id: string }

type Part = {
  text: string
  act?: Act
  isDim?: boolean
  isBold?: boolean
  /** A theme color for the text: a status mark's. */
  color?: string
  /** What the card's last line says while the pointer is on this part. */
  hint?: string
}
type Line = Part[]

const CLOSED: State = {
  isOpen: false,
  view: 'recent',
  project: null,
  offset: 0,
  hoverLine: -1,
  hoverPart: -1,
}

// A status in one cell and its theme color; a finished session has no mark.
const MARKS: Record<SessionStatus, { glyph: string; color?: string }> = {
  working: { glyph: '●', color: 'claude' },
  waiting: { glyph: '?', color: 'warning' },
  review: { glyph: '✓', color: 'success' },
  // No theme key is a blue on the desktop app, so this one is spelled out:
  // a mid blue that reads on a light page and a dark one.
  new: { glyph: '●', color: '#3b82f6' },
  done: { glyph: ' ' },
}
// What the marks mean, each in its color: the card's last line while the
// pointer is on no session. A narrow card gets short words, or none.
const legend = (columns: number): Line => {
  const words: [SessionStatus, string][] =
    columns >= 54
      ? [['working', 'working'], ['waiting', 'waiting for you'], ['review', 'review'], ['new', 'not opened']]
      : columns >= 34
        ? [['working', 'work'], ['waiting', 'wait'], ['review', 'review'], ['new', 'new']]
        : []
  const line: Line = [{ text: ' ' }]
  for (const [status, word] of words) {
    line.push({ text: MARKS[status].glyph, color: MARKS[status].color }, { text: ` ${word}  `, isDim: true })
  }
  const used = line.reduce((sum, part) => sum + part.text.length, 0)
  line.push({ text: ' '.repeat(Math.max(0, columns - used)) })

  return line
}

const pad = (text: string, width: number): string =>
  text.length >= width ? text.slice(0, width) : text + ' '.repeat(width - text.length)

// The page of `items` that starts at `offset`. `room` lines hold the list:
// one that fits is shown whole, and a longer one gives its last line to the
// pager, which steps through it a page at a time.
const page = <T,>(
  items: readonly T[],
  offset: number,
  size: number,
  room: number,
): { shown: T[]; start: number; step: number } => {
  if (items.length <= room) return { shown: [...items], start: 0, step: 0 }
  const step = Math.max(1, Math.min(size, room - 1))
  const last = Math.floor((items.length - 1) / step) * step
  const start = Math.min(Math.max(0, Math.floor(offset / step) * step), last)

  return { shown: items.slice(start, start + step), start, step }
}

const sessionLine = (
  row: SessionRow,
  columns: number,
  now: number,
  isProjectNamed: boolean,
): Line => {
  const when = age(row.at, now)
  const tail = row.isCurrent
    ? 'here'
    : isProjectNamed
      ? `${fit(nameOf(row.project), columns >= 72 ? 28 : 16)} · ${when}`
      : when
  const mark = MARKS[row.status]
  const room = Math.max(4, columns - tail.length - 5)
  const title = `${pad(fit(row.title, room), room)} `
  const hint = describe(row.status, row.detail)
  if (row.isCurrent) {
    return [
      { text: ` ${mark.glyph} `, color: mark.color },
      { text: title, isDim: true },
      { text: `${tail} `, isDim: true },
    ]
  }
  const act: Act = { kind: 'open', id: row.id }

  return [
    { text: ` ${mark.glyph} `, act, hint, color: mark.color },
    { text: title, act, hint },
    { text: `${tail} `, act, hint, isDim: true },
  ]
}

const header = (lead: Part[], columns: number): Line => {
  const close = ' × '
  const used = lead.reduce((sum, part) => sum + part.text.length, 0)

  return [
    ...lead,
    { text: ' '.repeat(Math.max(0, columns - used - close.length)) },
    { text: close, act: { kind: 'toggle' }, isDim: true },
  ]
}

// ` ‹ Prev      11–20 of 198      Next › `: the ends step a page, and an end
// with nowhere to go is left blank.
const pager = (start: number, count: number, total: number, step: number, columns: number): Line => {
  const prev = start > 0 ? ' ‹ Prev ' : ''
  const next = start + count < total ? ' Next › ' : ''
  const label = `${start + 1}–${start + count} of ${total}`
  const lead = Math.max(0, Math.floor((columns - label.length) / 2) - prev.length)
  const line: Line = []
  if (prev !== '') line.push({ text: prev, act: { kind: 'page', offset: start - step } })
  line.push({
    text: pad(' '.repeat(lead) + label, Math.max(0, columns - prev.length - next.length)),
    isDim: true,
  })
  if (next !== '') line.push({ text: next, act: { kind: 'page', offset: start + step } })

  return line
}

// The open card ends in one line that says how the session under the
// pointer stands, and what the marks mean while it is on none.
const withHint = (lines: Line[], state: State, columns: number): Line[] => {
  const hint = lines[state.hoverLine]?.[state.hoverPart]?.hint
  if (hint === undefined || hint === '') return [...lines, legend(columns)]

  return [...lines, [{ text: pad(fit(` ${hint}`, columns - 1), columns), isDim: true }]]
}

const build = (props: SwitcherProps, state: State): Line[] =>
  state.isOpen
    ? withHint(list(props, state), state, props.columns)
    : [[{ text: ' Recent ▴ ', act: { kind: 'toggle' } }]]

const list = (props: SwitcherProps, state: State): Line[] => {
  const { rows, now, columns } = props
  // The header and the hint line are the card's own.
  const room = Math.max(2, props.maxRows - 2)
  const lines: Line[] = []

  if (state.view === 'projects' && state.project !== null) {
    const project = state.project
    const own = rows.filter(row => row.project === project)
    const back: Part = {
      text: ` ‹ ${fit(nameOf(project), Math.max(4, columns - 9))} `,
      act: { kind: 'project', project: null },
      isBold: true,
    }
    lines.push(header([back], columns))
    const { shown, start, step } = page(own, state.offset, props.pageSize, room)
    for (const row of shown) lines.push(sessionLine(row, columns, now, false))
    if (step > 0) lines.push(pager(start, shown.length, own.length, step, columns))

    return lines
  }

  lines.push(
    header(
      [
        { text: ' Recent ', act: { kind: 'view', view: 'recent' }, isBold: state.view === 'recent', isDim: state.view !== 'recent' },
        { text: ' Projects ', act: { kind: 'view', view: 'projects' }, isBold: state.view === 'projects', isDim: state.view !== 'projects' },
      ],
      columns,
    ),
  )
  if (rows.length === 0) {
    lines.push([{ text: pad(' No sessions yet.', columns), isDim: true }])

    return lines
  }
  if (state.view === 'recent') {
    const { shown, start, step } = page(rows, state.offset, props.pageSize, room)
    for (const row of shown) lines.push(sessionLine(row, columns, now, true))
    if (step > 0) lines.push(pager(start, shown.length, rows.length, step, columns))

    return lines
  }
  const groups = byProject(rows)
  const { shown, start, step } = page(groups, state.offset, props.pageSize, room)
  for (const group of shown) {
    const tail = `${group.rows.length} `
    const width = Math.max(4, columns - tail.length - 2)
    const act: Act = { kind: 'project', project: group.project }
    lines.push([
      { text: ` ${pad(fit(nameOf(group.project), width), width)} `, act },
      { text: tail, act, isDim: true },
    ])
  }
  if (step > 0) lines.push(pager(start, shown.length, groups.length, step, columns))

  return lines
}

const partAt = (line: Line | undefined, x: number): number => {
  if (line === undefined) return -1
  let start = 0
  for (const [index, part] of line.entries()) {
    if (x >= start && x < start + part.text.length) return index
    start += part.text.length
  }

  return -1
}

const Switcher: ClientModule<SwitcherProps, State> = (props, surface) => {
  const { Box, Text } = surface.elements
  const state = surface.state ?? CLOSED
  const lines = build(props, state)
  const calm = { hoverLine: -1, hoverPart: -1 }

  const run = (act: Act): void => {
    if (act.kind === 'toggle') {
      if (!state.isOpen) surface.post({ type: 'opened' })
      surface.setState({ ...CLOSED, view: state.view, isOpen: !state.isOpen })
    } else if (act.kind === 'view') {
      surface.setState({ ...state, ...calm, view: act.view, project: null, offset: 0 })
    } else if (act.kind === 'project') {
      surface.setState({ ...state, ...calm, project: act.project, offset: 0 })
    } else if (act.kind === 'page') {
      // The pager stays lit: its end is under the pointer on the next page too.
      surface.setState({ ...state, offset: act.offset })
    } else {
      surface.post({ type: 'open', id: act.id })
      surface.setState({ ...CLOSED, view: state.view })
    }
  }

  // One listener, set anew at each call so it sees the lines just drawn.
  surface.onPointer(event => {
    if (event.type === 'leave') {
      if (state.hoverLine !== -1) surface.setState({ ...state, ...calm })

      return
    }
    const part = partAt(lines[event.y], event.x)
    const act = part === -1 ? undefined : lines[event.y]?.[part]?.act
    if (event.type === 'down') {
      if (event.button === 'left' && act !== undefined) run(act)

      return
    }
    // A move with a button held is a drag, and an `up` ends a press: neither
    // changes what is lit.
    if (event.type === 'up' || event.button !== undefined) return
    const hoverLine = act === undefined ? -1 : event.y
    const hoverPart = act === undefined ? -1 : part
    if (hoverLine !== state.hoverLine || hoverPart !== state.hoverPart) {
      surface.setState({ ...state, hoverLine, hoverPart })
    }
  })

  const lit = lines[state.hoverLine]?.[state.hoverPart]?.act

  return (
    <Box flexDirection="column">
      {lines.map((line, y) => (
        <Box flexDirection="row">
          {line.map(part => {
            const isLit = y === state.hoverLine && lit !== undefined && part.act === lit

            return (
              <Text
                wrap="truncate"
                bold={part.isBold === true}
                dimColor={part.isDim === true && !isLit}
                inverse={isLit}
                {...(part.color === undefined ? {} : { color: part.color })}
              >
                {part.text}
              </Text>
            )
          })}
        </Box>
      ))}
    </Box>
  )
}

export default Switcher
