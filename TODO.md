# TODO

What waits for upstream: each item names what it waits for and what to do then.

## Larger Markdown headings in kitty (text sizing protocol, OSC 66)

Waits for: kitty 1.0.0, its partial multicell characters (`x`, `y`, `c`, `r` of the
text sizing protocol); the last release, 0.51.1, lacks them.

Why it waits: pi-tui redraws a changed row with `\x1b[2K`, and erasing any cell of a
multicell character erases all of it: a heading drawn at scale 2 from row N is erased
by the redraw of row N+1 (every scroll of the transcript), and a heading whose first row
is above the view cannot be drawn at all. With parts, each row of a heading is drawn as
its own part (`y=<row>:r=1`), the parts of adjacent rows join into one character, and
the line-by-line redraw holds.

Then: in the transcript, beside `KittyPlaceholders` (`packages/tui/src/kitty-placeholders.ts`),
headings become OSC 66 parts row by row with their widths kept by harness (pi-tui counts
an OSC's text as zero columns: padding, overlays' slicing, the lane's mark, copy and
search depend on them); support found by a probe (the cursor's column before and after
`OSC 66;w=2; `) as glow does (`utils/textsize.go` of glow 3.1.0); H1 at `s=2`, H2 at
`s=2:n=3:d=4`, H3 bold; a toggle on the panel's UI tab. Ghostty parses OSC 66 but does
not draw it yet (ghostty-org/ghostty#10333).
