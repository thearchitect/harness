# Mermaid diagrams

harness draws Mermaid diagrams with one engine, mermaid 13 (no browser), everywhere it draws them:
as text in a terminal's cells, as SVG, as PNG through resvg with the bundle's own fonts (Liberation
Sans, the metrics of Arial that mermaid measures with). The settings `ui.mermaid`,
`ui.mermaid.images` and `ui.mermaid.source` ([settings.md](settings.md#interface-settings)) say how
a client draws a ```` ```mermaid ```` block of a reply.

## In a reply

Every client shows a block the same way, by `ui.mermaid` and `ui.mermaid.source`
(`packages/client/src/diagrams/block.ts`):

| `ui.mermaid` | being written | ended, it parses | ended, it does not |
|---|---|---|---|
| `off` | code | code | code |
| `final` | code | diagram | code, then the error's line |
| `streaming` | the last version that parsed as a diagram, else code | diagram | code, then the error's line |

With `ui.mermaid.source` on, the code stays above every diagram. A client draws only what is
ready: until a version is drawn, the block shows what it showed before (its last diagram, or its
code); a broken source while the reply is written is no error.

The web draws the diagram as graphics in the code block's frame (its language and Copy above it),
in the theme's colours, never wider than the transcript. The drawing runs in a Worker of its own
(`mermaid-worker.js` of the web build), started at the first diagram: one at a time, the last
change of a block replacing what it asked before. A browser without Workers, and the phone app,
show the code. `ui.mermaid.images` is the terminal's alone.

The TUI draws the diagram in the transcript's cells, in the theme's colours: boxes `borderMuted`,
labels `text`, arrows and series `accent`, axes and fills `muted`. In kitty and Ghostty, with
`ui.mermaid.images` and `ui.images.show` on, it draws it as an image instead: a PNG at the cell's
size, shrunk to the transcript's width, in the cells the terminal's images take
([architecture](../architecture.md)). Text wider than the transcript is no diagram: the code, then
`needs N columns, M available`. The drawing runs on a thread of the window's own, started at the
first diagram; a thread that fails is logged (`client_diagrams_failed`) and every block shows its
code until the window is started again.

## `harness diagram`

```
harness diagram [file|-] [--format text|svg|png] [-o file] [--width N] [--charset unicode|ascii] [--theme default|dark|neutral|forest] [--scale N]
```

Draws one diagram from a file, or from stdin (`-` or no file).

- `--format text` (the default): the diagram in characters, on stdout or into `-o`; `--width` its
  most columns (a terminal's width when written to one, else as wide as it is); `--charset ascii`
  without box drawing.
- `--format svg`: SVG with finished colours (no CSS variables), in mermaid's `--theme` (`default`
  by default).
- `--format png`: the same picture rasterized, `--scale` times its size (2 by default), on white;
  `--theme dark` on its own dark background. A PNG goes into `-o` or a pipe: written to a terminal,
  the command refuses it.

| Exit | When |
|---|---|
| `0` | drawn |
| `1` | the diagram's error — mermaid's message with the lines it points at, on stderr — or a wrong command line; with `--width`, a diagram wider than that (`needs N columns, M available`) |
| `2` | a format the diagram's type cannot draw |
