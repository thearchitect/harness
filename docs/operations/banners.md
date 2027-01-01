# Banners

A banner is a text in the large letters of a figlet font, for a document's title or a major
section of a long file. harness draws it with the bundle's own programs, on no PATH: figlet the
`.flf` fonts, toilet the `.tlf` ones, boxes the frames. One module draws for the operator's
`harness banner` and for the model's `banner` tool (`packages/extension/src/banner/`).

## `harness banner`

```
harness banner <text> [--size small|big | --font <name>] [--box <design>] [--comment '<prefix>'] [--width N]
harness banner --fonts | --boxes
```

The banner goes to stdout. `--size` is `small` (the default, the font `compact`) or `big`
(`ansiregular`); `--font` names any font, never together with `--size`. `--box` frames it in a
design of boxes; `--comment` puts its prefix before every line, frame included (`--comment '// '`);
`--width` wraps the words onto further bands of the font's rows (80 columns by default). `--fonts`
lists the fonts, each with its height and its name drawn in it; `--boxes` lists the designs. The
shell completes the fonts and the designs.

A font always draws the same height: the rows every character of the font leaves blank (the last
under `ansiregular`'s letters) are dropped, and a row only some characters reach (the tail of
`ansiregular`'s Q) stays under every text.

## Fonts

Each font lies in `share/harness/fonts/` with its source and licence in `<file>.license`, the
licences' texts beside them. A `.flf` font is named by its file's stem, a `.tlf` one by its whole
name.

| Font | Rows | Source | Licence |
|---|---|---|---|
| `compact` (small) | 3 | harness's own, drawn for it (`compact.ts`, its `.flf` generated) | MIT |
| `ansiregular` (big) | 6 | patorjk/figlet.js, `ANSI Regular.flf` | MIT |
| `bloody` | 10 | patorjk/figlet.js, `Bloody.flf` | MIT |
| `dosrebel` | 11 | patorjk/figlet.js, `DOS Rebel.flf` | MIT |
| `dosrebel.msdos` | 11 | patorjk/figlet.js, `Rebel.flf` | MIT |
| `miniwi` | 4 | patorjk/figlet.js, after josuah/miniwi | WTFPL |
| `halfiwi`, `maxiwi` | 4, 8 | miniwi converted by jason.green.io | WTFPL (miniwi's) |
| `termfig` | 6 | a FIGlet conversion of Terminus Font (flfgen); not Terminus Font | OFL-1.1 |
| `mono9.tlf`, `mono12.tlf` | 7, 9 | toilet's own, read from its `share/figlet` | WTFPL |

## The `banner` tool

The model never types a banner: it writes a marker with an ordinary edit, on a line of its own
where the banner goes,

```
<comment prefix>@banner <text> [size=small|big] [font=<name>] [box=<design>]
```

(`// @banner Planner`; in Markdown without a prefix), and calls `banner { path }`. Every marker of
the file becomes its banner, each line behind the marker line's indent and comment prefix, under
its source line `<prefix>banner: <text> · size=… · box=…`. In Markdown the banner is a
```` ```text ```` block under `<!-- banner: … -->`, and markers inside fenced blocks are left as
text. The model gets each banner's fields in YAML, never the banner:

```yaml
path: src/planner.ts
drawn:
  - text: Planner
    drawn_in: small
    row_count: 3
    column_count: 34
    first_line: 12
    last_line: 15
```

`banner { path, source_line, action }` takes the banner whose source line is `source_line`: `render` draws it
again from the source line, `remove` takes it out with its source line. Both first check that the
lines under it are its drawing: the font's height (in the source line's frame or in another), every
line with the indent and prefix (or the fences), only the font's and the frame's characters. A text
or a frame is changed by editing the source line, then `render`; a size or a font by `remove` and a
new marker.

The text is at most 24 characters of printable ASCII, the banner at most 100 columns wide, frame
included; an unknown size, font or design is refused with the allowed list. The change is
reviewed as an edit: refused in PLAN, asked in BUILD, scratch space free; a refusal writes nothing.
