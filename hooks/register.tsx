import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SessionRow, SessionStatus } from '../types'
import { age, byProject, fit, nameOf, parseHead, parseTail, parseWhole, statusOf } from './parse'
import type { Parsed, Tail } from './parse'
import { restarter } from './restart'
import type { SwitcherProps } from './switcher'

const PANE = 'recent-sessions'
const TITLE = 'Recent sessions'
// Where the desktop app keeps one JSON file per Code session, under HOME,
// and the link it opens a session by. Neither is a documented interface: an
// app update may move either, and the pane then says it could not read the
// list, or a press reports that the session did not open.
const STORE = 'Library/Application Support/Claude/claude-code-sessions'
const LINK = 'claude://claude.ai/epitaxy/'
// The app writes the fields the pane reads within the first 5 kB of a file
// that is often 200 kB, so the head is read and the rest left.
const HEAD_BYTES = 16_384
// How the last turn stands is written within the last 71 kB of every file
// seen so far, so the tail is read too.
const TAIL_BYTES = 98_304
// The switcher's props are held to 100,000 characters: the newest sessions
// with their status lines clipped stay well under it.
const CARD_SESSIONS = 160
const DETAIL_CHARS = 150
// A file's modification time is never older than its session's last
// activity, so the newest files hold the most recently active sessions.
const MAX_FILES = 200
const REFRESH_MS = 60_000
const ALL_RECENT = '*recent'
const WIDGET_ROWS = 5
const STATUS_WORD: Record<SessionStatus, string> = {
  working: 'working',
  waiting: 'waiting for you',
  review: 'ready for review',
  new: 'not opened',
  done: '',
}
const SWITCHER = 'switcher'
// The floating card's most: it stands over the transcript, so it stays small.
const CARD_MIN_COLUMNS = 28
// The desktop app's message box grows with its pane up to a fixed width,
// which is 98.8 character cells at any text size (674 pt at the default,
// where a cell is 6.8 pt). Under that, it is its pane less a margin at each
// side. No prop gives its width, so these are measured off screenshots.
const BOX_MAX_COLUMNS = 98.8
const PANE_MARGIN_COLUMNS = 7
// How the app frames the floating box, measured the same way. Its border is
// a fifteenth of a cell at each side, and the padding given here replaces
// the inset the app would add itself. The list takes whole cells, so the
// padding is what is left of the message box's width, at least a cell at
// each side. The box's right edge stands 1.2 cells past the message box's,
// so it is moved that far left.
const FRAME_BORDER_COLUMNS = 0.15
const FRAME_MIN_PADDING = 1
const FRAME_SHIFT = 1.2
// A sliver of air between the card and the message box under it.
const CARD_LIFT = 0.3
const CARD_ROWS = 18
// What stands in the switcher's place while its module rests after a
// failure: the closed chip's own words, as plain text.
const CHIP = ' Recent ▴ '

// Change the tag when a row's fields change: it declines what an earlier
// version stored, which outlives a reload.
const rows = atom({ plugin: 'recent-sessions', key: 'rows' } as const, [], {
  shape: 'rows-2',
})
const view = atom({ plugin: 'recent-sessions', key: 'view' } as const, 'recent')
const expanded = atom({ plugin: 'recent-sessions', key: 'expanded' } as const, [])
const note = atom({ plugin: 'recent-sessions', key: 'note' } as const, '')
// What each file said at the modification time it was read at, so a file
// that has not changed is not read again. A reload starts it empty.
type Read = { parsed: Parsed; tail: Tail }
const seen = new Map<string, { mtimeMs: number; read: Read | undefined }>()
let isScanning = false
let lastNote = ''
// When the rows were last read. The switcher's ages count from it and not
// from the clock, so its props change with the rows alone: every other
// redraw hands it what it has, and asks nothing of its module.
let scannedAt = 0
// Which mount of the switcher's module is drawn, and whether it rests after
// a failure on the surface.
const switcher = restarter(SWITCHER)
const readOne = async ($: EngineInterface, file: string, size: number): Promise<Read | undefined> => {
  const readWhole = async (): Promise<Read | undefined> => {
    const whole = await $.fs.read(file)
    const parsed = parseHead(whole.slice(0, HEAD_BYTES)) ?? parseWhole(whole)

    return parsed === undefined ? undefined : { parsed, tail: parseTail(whole) }
  }
  // A small file is read once; a large one at its two ends.
  if (size <= HEAD_BYTES + TAIL_BYTES) return readWhole()
  const parsed = parseHead(await $.fs.read(file, { offset: 0, length: HEAD_BYTES }))
  if (parsed === undefined) return readWhole()
  const tail = await $.fs.read(file, { offset: size - TAIL_BYTES, length: TAIL_BYTES })

  return { parsed, tail: parseTail(tail) }
}

const scan = async ($: EngineInterface): Promise<SessionRow[]> => {
  const home = await $.env.get('HOME')
  if (home === undefined || home === '') throw new Error('HOME is not set')
  const root = `${home}/${STORE}`
  const files: { file: string; mtimeMs: number; size: number }[] = []
  // The store is <account>/<organization>/local_<id>.json.
  for (const account of await $.fs.list(root)) {
    if (account.kind !== 'dir') continue
    for (const organization of await $.fs.list(`${root}/${account.name}`)) {
      if (organization.kind !== 'dir') continue
      const dir = `${root}/${account.name}/${organization.name}`
      for (const entry of await $.fs.list(dir)) {
        if (entry.kind === 'file' && /^local_.+\.json$/.test(entry.name)) {
          files.push({ file: `${dir}/${entry.name}`, mtimeMs: entry.mtimeMs, size: entry.size })
        }
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const newest = files.slice(0, MAX_FILES)

  for (let start = 0; start < newest.length; start += 16) {
    await Promise.all(
      newest.slice(start, start + 16).map(async ({ file, mtimeMs, size }) => {
        if (seen.get(file)?.mtimeMs === mtimeMs) return
        let read: Read | undefined
        try {
          read = await readOne($, file, size)
        } catch {
          // A file the app is rewriting, or one removed since the listing.
          read = undefined
        }
        seen.set(file, { mtimeMs, read })
      }),
    )
  }
  const kept = new Set(newest.map(one => one.file))
  for (const file of seen.keys()) if (!kept.has(file)) seen.delete(file)

  const mine = await $.session.id()
  const found: SessionRow[] = []
  for (const { file } of newest) {
    const read = seen.get(file)?.read
    if (read === undefined || read.parsed.isArchived) continue
    const { parsed, tail } = read
    const { status, detail } = statusOf(parsed.isOpened, tail)
    found.push({
      id: parsed.id,
      title: parsed.title,
      project: parsed.project,
      at: parsed.at,
      isCurrent: parsed.cliSessionId !== '' && parsed.cliSessionId === mine,
      status,
      detail: fit(detail, DETAIL_CHARS),
    })
  }

  return found.sort((a, b) => b.at - a.at)
}

const say = async ($: EngineInterface, text: string): Promise<void> => {
  if (text === lastNote) return
  lastNote = text
  await update($, note, () => text)
}

const refresh = async ($: EngineInterface): Promise<void> => {
  if (isScanning) return
  isScanning = true
  try {
    const list = await scan($)
    scannedAt = await $.clock.now()
    // Written even when nothing changed: the write redraws the pane, which
    // keeps each row's age current.
    await update($, rows, () => list)
    await say($, '')
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    await say($, `Could not read the desktop app's session list: ${why}`)
  } finally {
    isScanning = false
  }
}

const openSession = async ($: EngineInterface, id: string): Promise<void> => {
  try {
    const ran = await $.process.run(['/usr/bin/open', `${LINK}${id}`], {
      timeoutMs: 10_000,
    })
    if (ran.exitCode !== 0) {
      $.ui.toast(`Could not open the session: ${ran.stderr.trim() || `exit ${ran.exitCode}`}`)
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    $.ui.toast(`Could not open the session: ${why}`)
  }
}

const toggle = ($: EngineInterface, name: string): Promise<unknown> =>
  update($, expanded, list =>
    list.includes(name) ? list.filter(one => one !== name) : [...list, name],
  )

const count = (value: unknown, fallback: number): number =>
  typeof value === 'number' && value >= 1 ? Math.floor(value) : fallback

export const register: Register = (on, options) => {
  const recentCount = count(options.recentCount, 10)
  const perProject = count(options.perProject, 5)
  // 0 fits the card to the message box; a number fixes its width in cells.
  const cardColumns =
    typeof options.cardColumns === 'number' && options.cardColumns >= CARD_MIN_COLUMNS
      ? Math.floor(options.cardColumns)
      : 0

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'recent',
      description: 'Show the latest sessions from every project in a pane',
    })
    void refresh($)
    $.clock.every(REFRESH_MS, () => {
      void refresh($)
    })
    // The pane opens on /recent alone. One an earlier version of this mod
    // opened unasked may still wait undrawn: close it.
    void $.ui.close({ id: PANE }).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'recent' }, async $ => {
    void refresh($)
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return {
      text: opened.isPlaced
        ? 'Recent sessions pane opened.'
        : `The recent sessions pane is not drawn here: ${opened.reason}`,
    }
  })

  // The floating switcher: the cell beside the prompt takes no room, and a
  // box floats from it over the transcript, standing above the message box
  // at its right edge. The desktop app alone: what it opens are that app's
  // sessions.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)
    // The card is as wide as the message box, so its edges stand on the
    // message box's: whole cells of list, and padding for the rest.
    const box = Math.min(BOX_MAX_COLUMNS, e.props.floatColumns - PANE_MARGIN_COLUMNS)
    const room = box - FRAME_BORDER_COLUMNS - 2 * FRAME_MIN_PADDING
    const columns = Math.floor(cardColumns === 0 ? room : Math.min(cardColumns, room))
    const padding =
      cardColumns === 0 ? (box - FRAME_BORDER_COLUMNS - columns) / 2 : FRAME_MIN_PADDING
    const maxRows = Math.min(CARD_ROWS, e.props.floatRows - 2)
    if (columns < CARD_MIN_COLUMNS || maxRows < 4) return next(e)

    const { Box, Client, Text } = $.ui.resolve(e)
    const props: SwitcherProps = {
      rows: (await read($, rows)).slice(0, CARD_SESSIONS),
      now: scannedAt === 0 ? await $.clock.now() : scannedAt,
      pageSize: recentCount,
      maxRows,
      columns,
    }

    return (
      <Box>
        {/* No theme key names a surface, so the fill is `inverseText`: the
            color text takes on an inverted row, which sits near the page's
            own in light and dark alike and keeps plain text readable. */}
        <Box
          position="absolute"
          anchor="above"
          right={FRAME_SHIFT}
          bottom={CARD_LIFT}
          paddingX={padding}
          borderStyle="round"
          borderColor="promptBorder"
          backgroundColor="inverseText"
        >
          {switcher.isResting() ? (
            <Text dimColor>{CHIP}</Text>
          ) : (
            <Client key={switcher.key()} module="./switcher.tsx" props={props} />
          )}
        </Box>
      </Box>
    )
  })

  // The switcher's module failed on the surface: most often the app was too
  // busy to hear its answer in time. The engine draws the cell again once
  // this returns, and the chip is plain text in that drawing, so the app's
  // line of error goes. A timer then mounts the module anew.
  on('ui.fault', async ($, e, next) => {
    const wait = switcher.fault(e.element, await $.clock.now())
    if (wait === undefined) return next(e)
    $.ui.log(
      `recent-sessions: the switcher failed (${e.phase}: ${e.reason}); mounting it again in ${wait / 1000} s`,
      { to: 'debug' },
    )
    $.clock.after(wait, () => {
      switcher.wake()
      $.ui.invalidate('ui.render')
    })

    return next(e)
  })

  on('ui.message', async ($, e, next) => {
    const data: unknown = e.data
    if (switcher.owns(e.element) && typeof data === 'object' && data !== null) {
      const { type, id } = data as { type?: unknown; id?: unknown }
      if (type === 'opened') void refresh($)
      if (type === 'open' && typeof id === 'string' && /^local_[0-9a-f-]{36}$/.test(id)) {
        await openSession($, id)
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, rows)
    const mode = await read($, view)
    const open = await read($, expanded)
    const problem = await read($, note)
    const now = await $.clock.now()
    const room = Math.max(20, e.props.bodyColumns - 14)

    const row = (one: SessionRow, isProjectNamed: boolean) => {
      const word = STATUS_WORD[one.status]
      const tail =
        (word === '' ? '' : `${word} · `) +
        (isProjectNamed ? `${nameOf(one.project)} · ${age(one.at, now)}` : age(one.at, now))

      return one.isCurrent ? (
        <Text dimColor>
          {fit(one.title, room)} · this session
        </Text>
      ) : (
        // This build's Button takes one string child, so the dim part of a
        // row stands beside its Button and not inside it.
        <Box flexDirection="row" gap={1}>
          <Button key={`open:${one.id}`} plain onPress={() => openSession($, one.id)}>
            {fit(one.title, room)}
          </Button>
          <Text dimColor>{tail}</Text>
        </Box>
      )
    }

    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {list.length === 0 && <Text dimColor>{problem || 'No sessions yet.'}</Text>}
          {list.slice(0, WIDGET_ROWS).map(one => row(one, true))}
        </Box>
      )
    }

    const isAllRecent = open.includes(ALL_RECENT)
    const recent = isAllRecent ? list : list.slice(0, recentCount)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <Button
            key="view:recent"
            variant={mode === 'recent' ? 'primary' : 'secondary'}
            onPress={() => update($, view, () => 'recent')}
          >
            Recent
          </Button>
          <Button
            key="view:projects"
            variant={mode === 'projects' ? 'primary' : 'secondary'}
            onPress={() => update($, view, () => 'projects')}
          >
            Projects
          </Button>
          <Box flexGrow={1} />
          <Button key="refresh" plain dimColor onPress={() => refresh($)}>
            Refresh
          </Button>
        </Box>
        {problem !== '' && <Text color="error">{problem}</Text>}
        {list.length === 0 && problem === '' && <Text dimColor>No sessions yet.</Text>}
        {mode === 'recent' && (
          <Box flexDirection="column">
            {recent.map(one => row(one, true))}
            {list.length > recentCount && (
              <Button key={`more:${ALL_RECENT}`} plain dimColor onPress={() => toggle($, ALL_RECENT)}>
                {isAllRecent ? 'Show less' : `Show ${list.length - recentCount} more`}
              </Button>
            )}
          </Box>
        )}
        {mode === 'projects' &&
          byProject(list).map(group => {
            const isAll = open.includes(group.project)
            const shown = isAll ? group.rows : group.rows.slice(0, perProject)

            return (
              <Box flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  <Text bold>{nameOf(group.project)}</Text>
                  <Text dimColor>{String(group.rows.length)}</Text>
                </Box>
                {shown.map(one => row(one, false))}
                {group.rows.length > perProject && (
                  <Button
                    key={`more:${group.project}`}
                    plain
                    dimColor
                    onPress={() => toggle($, group.project)}
                  >
                    {isAll ? 'Show less' : `Show ${group.rows.length - perProject} more`}
                  </Button>
                )}
              </Box>
            )
          })}
      </Box>
    )
  })
}
