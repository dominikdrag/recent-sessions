#!/usr/bin/env python3
"""Draws the README's picture of the chip, from made-up sessions.

    docs/preview/render.py

It writes docs/chip.png. The lines are built by the mod's own surface module
(lines.mjs runs hooks/switcher.tsx), so the picture shows what the mod draws;
this script only paints them, with the sizes and colors measured off
screenshots of the chip in the Claude desktop app. It is a drawing, not a
capture of the app.

Needs Node with the `typescript` package (see lines.mjs), Pillow, and the
macOS system fonts.
"""

import json
import subprocess
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
OUT = HERE.parent / "chip.png"

# Everything is drawn at 2x.
CELL = 13.64  # a character cell's width
LINE = 28  # a row's height
PAD_X = 1.325 * CELL
PAD_Y = 22
BORDER = 2
COLUMNS = 96
MAX_ROWS = 12

INK = (21, 21, 21)
DIM = (97, 97, 97)
EDGE = (208, 208, 208)
PAGE = (255, 255, 255)
PLACEHOLDER = (140, 140, 140)
COLORS = {
    "claude": (188, 90, 62),
    "warning": (125, 92, 38),
    "success": (35, 112, 46),
    "#3b82f6": (63, 131, 244),
}

MONO = "/System/Library/Fonts/SFNSMono.ttf"
SANS = "/System/Library/Fonts/SFNS.ttf"
SYMBOLS = "/System/Library/Fonts/Menlo.ttc"


def sample_rows(now: int):
    rows = []
    for index, session in enumerate(json.loads((HERE / "sample-sessions.json").read_text())):
        rows.append({
            "id": f"local_{index:08d}-0000-0000-0000-000000000000",
            "title": session["title"],
            "project": f"/Users/sam/code/{session['project']}",
            "at": now - session["ageMinutes"] * 60_000,
            # The session the chip is drawn in: the one that is working.
            "isCurrent": session["status"] == "working",
            "status": session["status"],
            "detail": session["detail"],
        })
    return rows


def lines_for(rows, now):
    props = {"rows": rows, "now": now, "pageSize": 10, "maxRows": MAX_ROWS, "columns": COLUMNS}
    built = subprocess.run(
        ["node", str(HERE / "lines.mjs")],
        input=json.dumps({"isOpen": True, "props": props}),
        capture_output=True, text=True, check=True,
    )
    return json.loads(built.stdout)


def mono_font() -> ImageFont.FreeTypeFont:
    """The mono font at the size whose characters are one cell wide."""
    probe = ImageFont.truetype(MONO, 20)
    return ImageFont.truetype(MONO, round(20 * CELL / probe.getlength("M"), 2))


def draw_lines(draw, lines, left, top):
    font = mono_font()
    symbols = ImageFont.truetype(SYMBOLS, 22)
    for row, line in enumerate(lines):
        column = 0
        baseline = top + row * LINE + 20
        for part in line:
            color = COLORS.get(part.get("color")) or (DIM if part["isDim"] else INK)
            for char in part["text"]:
                x = left + column * CELL
                if char == "●":
                    # The app draws a round dot, larger than the font's own.
                    cx, cy = x + CELL / 2, baseline - 7.5
                    draw.ellipse((cx - 6.5, cy - 6.5, cx + 6.5, cy + 6.5), fill=color)
                elif char in "✓▴":
                    draw.text((x + CELL / 2, baseline), char, font=symbols, fill=color, anchor="ms")
                elif char != " ":
                    draw.text((x, baseline), char, font=font, fill=color, anchor="ls")
                column += 1


def main():
    now = int(time.time() * 1000)
    lines = lines_for(sample_rows(now), now)

    margin_x, margin_y, gap, box_height = 48, 40, 10, 78
    card_width = round(COLUMNS * CELL + 2 * PAD_X + 2 * BORDER)
    card_height = 2 * BORDER + 2 * PAD_Y + len(lines) * LINE
    width = card_width + 2 * margin_x
    height = margin_y + card_height + gap + box_height + margin_y

    image = Image.new("RGB", (width, height), PAGE)
    draw = ImageDraw.Draw(image)

    # The open list.
    draw.rounded_rectangle(
        (margin_x, margin_y, margin_x + card_width, margin_y + card_height),
        radius=22, fill=PAGE, outline=EDGE, width=BORDER,
    )
    draw_lines(draw, lines, margin_x + BORDER + PAD_X, margin_y + BORDER + PAD_Y)

    # The message box it stands on.
    top = margin_y + card_height + gap
    draw.rounded_rectangle(
        (margin_x, top, margin_x + card_width, top + box_height),
        radius=28, fill=PAGE, outline=EDGE, width=BORDER,
    )
    middle = top + box_height / 2
    draw.text((margin_x + 40, middle), "+", font=ImageFont.truetype(SANS, 40), fill=INK, anchor="mm")
    draw.text((margin_x + 78, middle), "Type / for commands",
              font=ImageFont.truetype(SANS, 30), fill=PLACEHOLDER, anchor="lm")

    image.save(OUT, optimize=True)
    print(f"Wrote {OUT} ({width}x{height}), {len(lines)} lines")


if __name__ == "__main__":
    main()
