# Mermaid diagrams

harness draws Mermaid diagrams with one engine, mermaid 13 (no browser), everywhere it draws them:
as text in a terminal's cells, as SVG, as PNG through resvg with the bundle's own fonts (Liberation
Sans, the metrics of Arial that mermaid measures with). The settings `ui.mermaid`,
`ui.mermaid.images` and `ui.mermaid.source` ([settings.md](settings.md#interface-settings)) say how
a client draws a ```` ```mermaid ```` block of a reply.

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
