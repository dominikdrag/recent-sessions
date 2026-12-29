# Recent Sessions

A [Claude Code mod](https://claude.com/resources/articles/claude-code-mods)
for the Claude desktop app. It floats a small **Recent** chip above the
message box of the Code tab. Click it and you get your latest sessions from
every project, each with its status, one click away.

The desktop app's sidebar groups sessions by project, and a mod cannot change
the sidebar. This puts a cross-project list where you already are: next to
the prompt.

<img src="docs/chip.png" width="723" alt="The open list above the message box: recent sessions from every project, each with a status mark, its project and its age, then a pager and a legend">

<sub>Made-up sessions. The picture is drawn from the mod's own code, not captured from the app: see <a href="docs/preview">docs/preview</a>.</sub>

Unofficial: not made by or affiliated with Anthropic.

## Install

In a Claude Code terminal session:

```
/plugin install recent-sessions --marketplace dominikdrag/recent-sessions
```

Answer `y` to add the marketplace, then pick the user scope so every session
gets it.

From a shell:

```bash
claude plugin install recent-sessions --marketplace dominikdrag/recent-sessions
```

In the desktop app, where `/plugin` does not run: click **+** next to the
prompt box, then **Plugins**, **Add marketplace** with
`dominikdrag/recent-sessions`, then **Add plugin**.

It is also listed in
[dominikdrag-marketplace](https://github.com/dominikdrag/dominikdrag-marketplace):

```
/plugin marketplace add dominikdrag/dominikdrag-marketplace
/plugin install recent-sessions@dominikdrag-marketplace
```

Sessions that are already running pick the mod up when they restart.

### Requirements

- macOS, with the Claude desktop app. The chip is drawn in the Code tab only.
- A Claude Code build whose mods can draw beside the prompt. It was written
  and tested on 2.1.358; an older build refuses parts of it.

## Use

- Click `Recent ▴` to open the list, and a row to open that session.
- `Projects` lists your projects, newest first. Click one for its sessions,
  and `‹` to go back.
- A list longer than the card ends in a pager: `‹ Prev` and `Next ›` step a
  page.
- The last line explains the status marks, or says how the session under the
  pointer stands: its open question, or its last turn in a line.
- `×` closes the list.
- `/recent` opens the same sessions as a pane, with five per project.

The chip takes no keys. For a searchable, keyboard-driven picker on a global
shortcut, see [session-switcher](https://github.com/dominikdrag/session-switcher).

### Status marks

| Mark | Status | Meaning |
|---|---|---|
| orange `●` | working | a turn is running |
| `?` | waiting for you | the last turn ended on a question; the question is shown |
| `✓` | ready for review | the last turn ended with work to look at |
| blue `●` | not opened yet | you never opened the session: a scheduled run, or one another session started |
| none | done | anything else |

This is not the sidebar's own dot. The app keeps "unread" somewhere a mod
cannot read, so a session you opened once and that finished later in the
background shows no mark. A session stopped on a permission prompt is not
marked either.

### Options

Set them where your client lists a plugin's options (`/config` in a terminal
session).

| Option | Default | What it does |
|---|---|---|
| `recentCount` | 10 | Rows on one page of the floating list |
| `perProject` | 5 | Sessions each project lists in the `/recent` pane before "Show more" |
| `cardColumns` | 0 | Width of the open list in character cells; 0 fits it to the message box |

## How it works, and what can break

The mod reads the desktop app's own session files and opens a session through
the app's own link. Neither is a documented interface, so an app update can
break the mod:

- Sessions come from
  `~/Library/Application Support/Claude/claude-code-sessions/<account>/<organization>/local_<id>.json`.
  A file is often 200 kB or more, so only its two ends are read: the title,
  folder, last activity and archived flag sit in the first 16 kB, and how the
  last turn stands in the last 96 kB.
- A session is opened with `open claude://claude.ai/epitaxy/local_<id>`.

Other limits:

- Only the 200 most recently modified session files are read, which covers
  roughly the last month of a busy setup. Archived sessions are left out.
- A worktree session is listed under its repository.
- The list refreshes every minute, and each time you open it.
- In a split view the session opens in the first (leftmost) pane, whichever
  pane you clicked the chip in. The app's link names a session but not a
  pane, and the engine gives a mod no other way to switch what a pane shows.
- The app gives the chip two seconds to draw. When the app is busy, for
  example while it opens a session with a very long transcript, the chip can
  miss that and the app unmounts it. The chip then shows as dim text for a
  few seconds and starts again by itself (3 s after the first miss, longer
  if it keeps missing).
- The open list is sized to the message box. The engine gives a mod no width
  for that box, so the sizes were measured off screenshots at the app's
  default text size (`BOX_*`, `PANE_*` and `FRAME_*` in `hooks/register.tsx`).
  If the edges are off for you, set `cardColumns`.

### What it touches

Mods run with the same access as Claude Code itself; they are not sandboxed.
This one:

- reads `HOME` and the session files named above;
- runs `/usr/bin/open` with a `claude://` link when you pick a session;
- makes no network requests and writes no files.

On install, Claude Code warns that "a hook may approve or rewrite every tool
call" and that it could not check what the hook does. It says this of any mod
that ships a hooks module, because such code is not analysed. This mod hooks
no tool event: `claude plugin validate` on a checkout lists exactly what it
hooks and calls.

## Develop

The mod is one hooks module (`hooks/register.tsx`), one surface module that
draws the chip and its list (`hooks/switcher.tsx`), the parsing they share
(`hooks/parse.ts`) and the rule for starting the chip again after the app
unmounts it (`hooks/restart.ts`). `types/index.d.ts` is its state contract.

Validate and test with the engine the desktop app runs, not with an older
`claude` on your PATH. The app's engine is at
`~/Library/Application Support/Claude/claude-code/<version>/<build>/claude.app/Contents/MacOS/claude`.

```bash
"$ENGINE" plugin validate .
```

```bash
"$ENGINE" plugin test .
```

To try a change, name your checkout in `CLAUDE_CODE_PLUGIN_DIRS` (in the
`env` block of `~/.claude/settings.json`) and start a session.

`tsc -p .` type-checks the mod once the engine has loaded your checkout that
way: it writes `.claude-plugin/types/`, which `tsconfig.json` extends. Before
that, `tsc` reports that file as missing and checks nothing useful.

When the chip fails in the app, the app logs why in
`~/Library/Logs/Claude/claude.ai-web.log`, on lines with
`engine surface: Client`.

The README's picture is drawn by `docs/preview/render.py`. It runs
`hooks/switcher.tsx` on the made-up sessions in
`docs/preview/sample-sessions.json` and paints the lines it gets, so redraw
it after a change to what the chip shows. It needs Node with the `typescript`
package, Pillow and the macOS system fonts.

```bash
python3 docs/preview/render.py
```

## License

[MIT](LICENSE)
