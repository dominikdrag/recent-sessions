import { expect, mock, test } from 'claude-code/testing'
import type { FsEntry, On } from 'claude-code'
import type { MockClock } from 'claude-code/testing'

import { FAULT_QUIET_MS, restarter } from '../hooks/restart'

const HOME = '/Users/me'
const ROOT = `${HOME}/Library/Application Support/Claude/claude-code-sessions`
const DIR = `${ROOT}/account/organization`
const NOW = 1_800_000_000_000

const PANE = {
  plugin: 'recent-sessions',
  component: 'Pane',
  requestId: 'recent-sessions',
  props: {
    title: 'Recent sessions',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const BESIDE = {
  plugin: 'recent-sessions',
  component: 'BesidePrompt',
  props: { maxColumns: 12, floatRows: 30, floatColumns: 100, isWorking: false, view: {} },
} as const

const idOf = (n: number): string =>
  `local_${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`

// A session file as the desktop app writes it: the fields the lists read
// first, then the bulk of the record, then how the last turn stands.
const record = (
  n: number,
  fields: Record<string, unknown> = {},
  end: Record<string, unknown> = {},
  bulk = 40_000,
): string =>
  JSON.stringify({
    sessionId: idOf(n),
    cliSessionId: `cli-${n}`,
    cwd: '/work/alpha',
    originCwd: '/work/alpha',
    lastFocusedAt: NOW - n * 60_000,
    lastActivityAt: NOW - n * 60_000,
    isArchived: false,
    title: `Session ${n}`,
    ...fields,
    bulk: 'x'.repeat(bulk),
    ...end,
  })

const beta = { cwd: '/work/beta', originCwd: '/work/beta' }
const asked = {
  postTurnSummary: { status_category: 'blocked', status_detail: 'Built it', needs_action: 'Ship it?' },
}
const FILES: Record<string, string> = {
  [`${DIR}/${idOf(1)}.json`]: record(1),
  // A turn is open: working.
  [`${DIR}/${idOf(2)}.json`]: record(2, beta, { turnOpenAt: NOW }),
  // Its last turn ended on a question. A large file, read at its two ends.
  [`${DIR}/${idOf(3)}.json`]: record(3, beta, asked, 150_000),
  // Never opened.
  [`${DIR}/${idOf(4)}.json`]: record(4, { ...beta, lastFocusedAt: undefined }),
  [`${DIR}/${idOf(5)}.json`]: record(5, beta, {
    postTurnSummary: { status_category: 'review_ready', status_detail: 'PR is up', needs_action: '' },
  }),
  [`${DIR}/${idOf(6)}.json`]: record(6, beta),
  [`${DIR}/${idOf(7)}.json`]: record(7, beta),
  [`${DIR}/${idOf(8)}.json`]: record(8, { isArchived: true }),
  [`${DIR}/${idOf(9)}.json`]: record(9, { cwd: '/work/alpha/.claude/worktrees/fix-1' }),
  [`${DIR}/${idOf(10)}.json`]: record(10, { cliSessionId: 'cli-me', title: 'Mine' }),
}

const entry = (name: string, kind: FsEntry['kind'], mtimeMs = 0, size = 0): FsEntry => ({
  name,
  kind,
  size,
  mtimeMs,
  isLink: false,
})

const listing = (path: string): FsEntry[] => {
  if (path === ROOT) return [entry('account', 'dir')]
  if (path === `${ROOT}/account`) return [entry('organization', 'dir')]

  return Object.keys(FILES).map((file, index) =>
    entry(file.slice(DIR.length + 1), 'file', NOW - index, FILES[file]?.length ?? 0),
  )
}

// Nothing sits beneath the plugin in a test: these hooks stand for the
// engine and the machine. They answer what the pane reads and record what
// it opens.
const world = (
  on: On,
): {
  opened: string[]
  reads: { path: string }[]
  seat: { isPlaced: boolean }
  clock: MockClock
} => {
  const opened: string[] = []
  const reads: { path: string }[] = []
  // Whether the surface seats the pane: false stands for a view too narrow
  // for a pane nobody asked for.
  const seat = { isPlaced: true }
  mock.env(on, { HOME })
  const clock = mock.clock(on, { now: NOW })
  on('command.register', () => ({ value: { command: 'recent' } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.open', () => ({
    value: seat.isPlaced
      ? { isPlaced: true }
      : { isPlaced: false, reason: 'unasked panes need 144 columns, this view has 96' },
  }))
  on('ui.panes', () => ({
    value: [
      {
        id: 'recent-sessions',
        title: 'Recent sessions',
        isShown: seat.isPlaced,
        isFocused: false,
        isPlaced: seat.isPlaced,
      },
    ],
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'cli-me' }))
  on('fs.list', (_, e) => ({ value: listing(e.path) }))
  on('fs.read', (_, e) => {
    reads.push({ path: e.path })
    const whole = FILES[e.path] ?? ''

    const from = e.offset ?? 0

    return { value: e.length === undefined ? whole.slice(from) : whole.slice(from, from + e.length) }
  })
  on('process.run', (_, e) => {
    opened.push(e.argv.join(' '))

    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  return { opened, reads, seat, clock }
}

test('the pane lists sessions from every project and opens one on a press', async ($, on) => {
  const { opened, reads } = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    await ui.redraw()

    const first = await ui.find({ key: `open:${idOf(1)}` })
    expect(first?.text).toBe('Session 1')
    expect(await ui.find({ type: 'Text', text: 'alpha · 1m' })).toBeDefined()
    // An archived session is left out; this session is named, not a button.
    expect(await ui.find({ key: `open:${idOf(8)}` })).toBeUndefined()
    expect(await ui.find({ key: `open:${idOf(10)}` })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /Mine · this session/ })).toBeDefined()

    opened.length = 0
    await ui.press({ key: `open:${idOf(2)}` })
    expect(opened).toEqual([`/usr/bin/open claude://claude.ai/epitaxy/${idOf(2)}`])
    await ui.unmount()
  }

  // Each file is read once, however often the list is refreshed, and the
  // large one at its two ends: an unchanged file is not read again.
  const large = `${DIR}/${idOf(3)}.json`
  expect(reads.filter(read => read.path === large)).toHaveLength(2)
  expect(reads.filter(read => read.path !== large).map(read => read.path).sort()).toEqual(
    Object.keys(FILES).filter(file => file !== large).sort(),
  )
})

test('a project lists five sessions until Show more is pressed', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'view:projects' })
  await ui.redraw()

  const betaRows = async (): Promise<number> => {
    let shown = 0
    for (const n of [2, 3, 4, 5, 6, 7]) {
      if ((await ui.find({ key: `open:${idOf(n)}` })) !== undefined) shown += 1
    }

    return shown
  }

  expect(await betaRows()).toBe(5)
  expect((await ui.find({ key: 'more:/work/beta' }))?.text).toBe('Show 1 more')
  // A worktree's session is listed under its repository, which has no more.
  expect(await ui.find({ key: `open:${idOf(9)}` })).toBeDefined()
  expect(await ui.find({ key: 'more:/work/alpha' })).toBeUndefined()

  await ui.press({ key: 'more:/work/beta' })
  await ui.redraw()
  expect(await betaRows()).toBe(6)
  expect((await ui.find({ key: 'more:/work/beta' }))?.text).toBe('Show less')
  await ui.unmount()
})

test('as a widget the pane draws the five newest and no controls', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await dock.press({ key: 'refresh' })
  await dock.unmount()

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, placement: 'widget' },
    surface: 'desktop',
  })
  expect(await ui.find({ key: 'view:recent' })).toBeUndefined()
  expect(await ui.find({ key: `open:${idOf(5)}` })).toBeDefined()
  expect(await ui.find({ key: `open:${idOf(6)}` })).toBeUndefined()
  await ui.unmount()
})

// The widths, in cells, of the lines the switcher drew: one when they agree.
const lineWidths = async (ui: {
  findAll: (query: { type: string; in: string }) => Promise<{ children: unknown[] }[]>
}): Promise<number[]> => {
  const widths = new Set<number>()
  for (const line of await ui.findAll({ type: 'Box', in: 'switcher' })) {
    const texts = line.children.filter(
      (child): child is { type: string; children: unknown[] } =>
        typeof child === 'object' && child !== null && (child as { type?: unknown }).type === 'Text',
    )
    if (texts.length === 0) continue
    widths.add(texts.reduce((sum, text) => sum + String(text.children[0] ?? '').length, 0))
  }

  return [...widths]
}

test('the floating switcher opens, lists sessions and opens one on a click', async ($, on) => {
  const { opened } = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await dock.press({ key: 'refresh' })
  await dock.unmount()

  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })
  const inside = { in: 'switcher' } as const
  const drawn = async (): Promise<string[]> =>
    (await ui.findAll({ type: 'Text', ...inside })).map(one => one.text)
  const click = (x: number, y: number): Promise<void> =>
    ui.pointer({ type: 'down', x, y, button: 'left', ...inside })

  // Closed, it is one chip.
  expect(await drawn()).toEqual([' Recent ▴ '])

  // Open: a header, then the sessions newest first, each one row.
  await click(2, 0)
  // A pane of 100 cells is narrower than the message box at its widest:
  // the card is the pane less its margins of 7, and the list the whole
  // cells that leaves inside the frame.
  expect(await lineWidths(ui)).toEqual([90])
  expect(await ui.find({ type: 'Text', text: /^Session 1 /, ...inside })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'alpha · 1m ', ...inside })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Session 8 /, ...inside })).toBeUndefined()

  // Each session's status is a mark before its title, and the card's last
  // line explains the marks until the pointer is on a session.
  const marks = (await ui.findAll({ type: 'Text', ...inside }))
    .filter(one => /^ \S $/.test(one.text) && one.props.color !== undefined)
    .map(one => `${one.text.trim()} ${String(one.props.color)}`)
  expect(marks).toEqual(['● claude', '? warning', '● #3b82f6', '✓ success'])
  expect(await ui.find({ type: 'Text', text: ' waiting for you  ', ...inside })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' not opened  ', ...inside })).toBeDefined()
  await ui.pointer({ type: 'move', x: 5, y: 3, ...inside })
  expect(await ui.find({ type: 'Text', text: /^ Waiting for you: Ship it\?/, ...inside })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' not opened  ', ...inside })).toBeUndefined()

  // Line 1 is the newest session: a click opens it and closes the card.
  await click(5, 1)
  expect(opened).toEqual([`/usr/bin/open claude://claude.ai/epitaxy/${idOf(1)}`])
  expect(await drawn()).toEqual([' Recent ▴ '])

  // Projects, then beta (the second project): its six sessions, and none
  // of alpha's. A list that fits the card has no pager.
  await click(2, 0)
  await click(12, 0)
  expect(await ui.find({ type: 'Text', text: /^ beta /, ...inside })).toBeDefined()
  await click(3, 2)
  expect(await ui.find({ type: 'Text', text: /^Session 7 /, ...inside })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Session 1 /, ...inside })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: / of 6/, ...inside })).toBeUndefined()

  // Back to the list of projects.
  await click(2, 0)
  expect(await ui.find({ type: 'Text', text: /^ alpha /, ...inside })).toBeDefined()
  await ui.unmount()
})

test('a list longer than the card is stepped through a page at a time', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await dock.press({ key: 'refresh' })
  await dock.unmount()

  // A short card: a header, three sessions, the pager and the hint line.
  // Nine sessions are listed.
  const ui = await $.ui.mount({
    ...BESIDE,
    props: { ...BESIDE.props, floatRows: 8 },
    surface: 'desktop',
  })
  const inside = { in: 'switcher' } as const
  const has = async (text: RegExp): Promise<boolean> =>
    (await ui.find({ type: 'Text', text, ...inside })) !== undefined
  const click = (x: number, y: number): Promise<void> =>
    ui.pointer({ type: 'down', x, y, button: 'left', ...inside })

  await click(2, 0)
  expect(await has(/^Session 3 /)).toBe(true)
  expect(await has(/^Session 4 /)).toBe(false)
  expect(await has(/1–3 of 9/)).toBe(true)
  expect(await has(/Prev/)).toBe(false)

  // The pager is the fifth line; Next is at its right end.
  await click(86, 4)
  expect(await has(/^Session 4 /)).toBe(true)
  expect(await has(/^Session 6 /)).toBe(true)
  expect(await has(/^Session 3 /)).toBe(false)
  expect(await has(/4–6 of 9/)).toBe(true)

  await click(86, 4)
  expect(await has(/^Session 9 /)).toBe(true)
  expect(await has(/^Mine /)).toBe(true)
  expect(await has(/7–9 of 9/)).toBe(true)
  expect(await has(/Next/)).toBe(false)

  // Prev is at the pager's left end.
  await click(2, 4)
  expect(await has(/4–6 of 9/)).toBe(true)
  await ui.unmount()
})

test('in a wide pane the card is as wide as the message box at its widest', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    ...BESIDE,
    props: { ...BESIDE.props, floatColumns: 180, maxColumns: 30 },
    surface: 'desktop',
  })
  await ui.pointer({ type: 'down', x: 2, y: 0, button: 'left', in: 'switcher' })
  // 98.8 cells of message box: 96 of list, and the rest is the frame's
  // border and its padding, the same at each side.
  expect(await lineWidths(ui)).toEqual([96])
  const card = (await ui.findAll({ type: 'Box' })).find(one => one.props.position === 'absolute')
  expect(card?.props.paddingX).toBeGreaterThan(1.3)
  expect(card?.props.paddingX).toBeLessThan(1.35)
  await ui.unmount()
})

test('the switcher is left out where the float has no room', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    ...BESIDE,
    props: { ...BESIDE.props, floatRows: 3 },
    surface: 'desktop',
  })
  expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
  await ui.unmount()
})

test('a redraw between two reads of the sessions hands the switcher the props it has', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await dock.press({ key: 'refresh' })
  await dock.unmount()

  const ui = await $.ui.mount({ ...BESIDE, surface: 'desktop' })
  const handed = async (): Promise<string> =>
    JSON.stringify((await ui.find({ type: 'Client' }))?.props.props)
  const before = await handed()
  expect(before).toContain('Session 1')

  // A turn starts twenty seconds on: the cell is drawn again, and the app
  // has nothing new to ask the switcher's module to draw.
  await clock.advance(20_000)
  await ui.redraw({ ...BESIDE.props, isWorking: true })
  expect(await handed()).toBe(before)

  // The next read of the sessions, a minute after the last, moves the ages.
  await clock.advance(40_000)
  await ui.redraw()
  expect(await handed()).not.toBe(before)
  await ui.unmount()
})

test('a switcher that failed rests, then is mounted anew under a new key', () => {
  const switcher = restarter('switcher')
  expect(switcher.key()).toBe('switcher')
  expect(switcher.isResting()).toBe(false)

  // The first failure rests three seconds; while resting, more is not news.
  expect(switcher.fault('switcher', NOW)).toBe(3_000)
  expect(switcher.isResting()).toBe(true)
  expect(switcher.fault('switcher', NOW + 100)).toBeUndefined()
  switcher.wake()
  expect(switcher.isResting()).toBe(false)
  expect(switcher.key()).toBe('switcher:1')
  expect(switcher.owns('switcher')).toBe(true)
  expect(switcher.owns('switcher:1')).toBe(true)
  expect(switcher.owns('other')).toBe(false)

  // A late word about the mount given up changes nothing.
  expect(switcher.fault('switcher', NOW + 4_000)).toBeUndefined()
  expect(switcher.isResting()).toBe(false)

  // Failures in a row wait longer each time, up to the longest wait.
  const waits: (number | undefined)[] = []
  for (let n = 1; n <= 6; n += 1) {
    waits.push(switcher.fault(switcher.key(), NOW + n * 5_000))
    switcher.wake()
  }
  expect(waits).toEqual([10_000, 30_000, 60_000, 300_000, 300_000, 300_000])
  expect(switcher.key()).toBe('switcher:7')

  // One long after the last starts the waits over.
  expect(switcher.fault('switcher:7', NOW + 30_000 + FAULT_QUIET_MS + 1)).toBe(3_000)
})
