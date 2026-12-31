// Mermaid's one engine for every client (mermaid 13: no DOM): a diagram as text in cells, each run
// with its role, or as SVG in the colours of harness's theme or in one of mermaid's own themes. It
// runs where a diagram's work belongs — the TUI's and the web's diagram workers, `harness diagram`
// — never on a window's main thread: its first render is tens of milliseconds and the module is
// large. Nothing here reads files or the manifest (tui/src/diagram-raster.ts does), so a browser's
// worker takes it as it is.
//
// "The last valid": a reply still being written holds a diagram that does not parse yet; drawn
// live, such a source gets the drawing of the longest source already drawn live that begins it (a
// live message has no id, and printing only appends). The memory holds the sources, not their
// drawings, so a new width or theme redraws the prefix as it is asked now; it is bounded, because
// the wrapper lives as long as its worker.

import { createMermaid, MermaidError } from "mermaid";

/** What a cell of a text drawing is part of. */
export type DiagramRole = "label" | "border" | "connector" | "axis" | "series" | "fill";

/** A run of a text drawing's row, with what it is part of (none: space between the parts). */
export type StyledRun = { text: string; role?: DiagramRole };

/** The colours a diagram is drawn in (a client's theme): `dark` when the background is dark (isDarkBackground). */
export type DiagramColors = { background: string; text: string; border: string; fill: string; line: string; accent: string; dark: boolean };

/** Mermaid's own themes, with their finished colours (`harness diagram --theme`). */
export type DiagramTheme = "default" | "dark" | "neutral" | "forest";

export const DIAGRAM_THEMES: readonly DiagramTheme[] = ["default", "dark", "neutral", "forest"];

export type DiagramCharset = "unicode" | "ascii";

/**
 * Why a diagram is not drawn: its source (`syntax`), no diagram type it names (`type`), a format its
 * type cannot draw (`format`), one of mermaid's limits (`limit`), too wide for its place (`width`),
 * mermaid's own fault (`internal`).
 */
export type DiagramFailureReason = "syntax" | "type" | "format" | "limit" | "width" | "internal";

/** A diagram not drawn: one line for a row of the UI, the reason, and mermaid's code frame where it has one. */
export type DiagramFailure = { failure: string; reason: DiagramFailureReason; frame?: string };

export type DiagramText = { rows: StyledRun[][]; columns: number };

export type DiagramSvg = { svg: string; width: number; height: number };

/** How many live sources the last valid drawing is looked for among. */
export const LIVE_SOURCES = 8;

/**
 * The registry's ids that are no diagrams: the error diagram and front matter. `preload` refuses
 * them (UNSUPPORTED_DIAGRAM).
 */
const NOT_DIAGRAMS = new Set(["error", "---"]);

/** The themes a call may name: `base` for harness's colours, and mermaid's own. */
const THEMES = ["base", ...DIAGRAM_THEMES];

type Mermaid = ReturnType<typeof createMermaid>;

let engine: Mermaid | undefined;
let preparing: Promise<void> | undefined;

/** Sources drawn live, the most recent last (a Map keeps its insertion order). */
const live = new Map<string, true>();

/** Loads mermaid with every diagram type, its text drawing and the themes: then `text` and `svg` draw synchronously. */
export function prepare(): Promise<void> {
  preparing ??= (async () => {
    const mermaid = createMermaid();
    // no theme here: what initialize sets would bleed into every call's own theme
    mermaid.initialize({ deterministic: true, output: { cssVariables: false } });
    const types = mermaid
      .getRegisteredDiagramsMetadata()
      .map((diagram) => diagram.id)
      .filter((id) => !NOT_DIAGRAMS.has(id));
    await mermaid.preload({ types, formats: ["ascii"], themes: THEMES });
    engine = mermaid;
  })();
  return preparing;
}

/** Whether `prepare` has finished. */
export function ready(): boolean {
  return engine !== undefined;
}

/** A diagram as text in cells, at most `width` columns wide (Infinity: no limit). */
export function text(src: string, options: { width: number; charset: DiagramCharset; live: boolean }): DiagramText | DiagramFailure {
  const mermaid = loaded();
  return drawn(src, options.live, (source) => {
    const maxWidth = Number.isFinite(options.width) ? { maxWidth: options.width } : {};
    const result = mermaid.renderSync(source, { format: "ascii", styled: true, placeholders: true, ascii: { charset: options.charset, ...maxWidth } });
    if (result.columns > options.width) {
      return { failure: `needs ${result.columns} columns, ${options.width} available`, reason: "width" };
    } else {
      const rows = result.styledRows.map((row) => row.map((run): StyledRun => (run.role !== undefined ? { text: run.text, role: run.role } : { text: run.text })));
      return { rows, columns: result.columns };
    }
  });
}

/** A diagram as SVG with finished colours (no CSS variables): harness's colours, or one of mermaid's themes. */
export function svg(src: string, colors: DiagramColors | DiagramTheme, options: { live: boolean }): DiagramSvg | DiagramFailure {
  const mermaid = loaded();
  const config = typeof colors === "string" ? { theme: colors } : { theme: "base" as const, themeVariables: themeVariablesOf(colors) };
  return drawn(src, options.live, (source) => {
    const result = mermaid.renderSync(source, { placeholders: true, config });
    return { svg: result.svg, width: result.width, height: result.height };
  });
}

/** Whether a `#rrggbb` colour is dark: its relative luminance (sRGB, WCAG) below one half. */
export function isDarkBackground(color: string): boolean {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (hex === null) {
    throw new Error(`not a #rrggbb colour: ${color}`);
  } else {
    const [red, green, blue] = hex.slice(1).map((part) => {
      const channel = Number.parseInt(part, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.5;
  }
}

/** A diagram's error as a failure; anything else — a resource not loaded, not mermaid's error — is harness's bug, thrown. */
export function failureOf(error: unknown): DiagramFailure {
  if (!(error instanceof MermaidError)) {
    throw error;
  } else {
    const failure = { failure: error.shortMessage, frame: error.message };
    switch (error.code) {
      case "SYNTAX":
      case "SEMANTIC":
        return { ...failure, reason: "syntax" };
      case "UNSUPPORTED_DIAGRAM":
        return { ...failure, reason: "type" };
      case "UNSUPPORTED_FORMAT":
        return { ...failure, reason: "format" };
      case "LIMIT":
        return { ...failure, reason: "limit" };
      case "INTERNAL":
        return { ...failure, reason: "internal" };
      case "NOT_LOADED":
        throw error;
      default:
        throw new Error(`unknown code of a mermaid error: ${String(error.code satisfies never)}`);
    }
  }
}

function loaded(): Mermaid {
  if (engine === undefined) {
    throw new Error("mermaid is not prepared: await prepare() first");
  } else {
    return engine;
  }
}

/** Harness's colours as the `base` theme's variables; what is not named here base derives from them. */
function themeVariablesOf(colors: DiagramColors): Record<string, string | boolean> {
  return {
    darkMode: colors.dark,
    background: colors.background,
    primaryColor: colors.fill,
    mainBkg: colors.fill,
    noteBkgColor: colors.fill,
    primaryTextColor: colors.text,
    secondaryTextColor: colors.text,
    tertiaryTextColor: colors.text,
    textColor: colors.text,
    noteTextColor: colors.text,
    primaryBorderColor: colors.border,
    noteBorderColor: colors.border,
    lineColor: colors.line,
    secondaryColor: colors.accent,
  };
}

/** One drawing of a source; drawn live, a source that does not parse yet gets its longest drawn prefix's drawing. */
function drawn<T extends object>(src: string, isLive: boolean, draw: (source: string) => T | DiagramFailure): T | DiagramFailure {
  const result = attempt(src, draw);
  if (!isLive) {
    return result;
  } else if (!("failure" in result) || result.reason === "width") {
    // it parsed: a prefix for what comes after it
    remember(src);
    return result;
  } else if (result.reason === "syntax" || result.reason === "type") {
    const prefix = longestPrefix(src);
    if (prefix === undefined) {
      return result;
    } else {
      const again = attempt(prefix, draw);
      if ("failure" in again) {
        return result;
      } else {
        remember(prefix);
        return again;
      }
    }
  } else {
    return result;
  }
}

function attempt<T extends object>(src: string, draw: (source: string) => T | DiagramFailure): T | DiagramFailure {
  try {
    return draw(src);
  } catch (error) {
    return failureOf(error);
  }
}

function remember(src: string): void {
  live.delete(src);
  live.set(src, true);
  if (live.size > LIVE_SOURCES) {
    const oldest = live.keys().next();
    if (oldest.done !== true) {
      live.delete(oldest.value);
    } else {
      // cannot be: the map holds more than the bound
    }
  } else {
    // within the bound
  }
}

function longestPrefix(src: string): string | undefined {
  let best: string | undefined;
  for (const source of live.keys()) {
    if (source.length < src.length && src.startsWith(source) && (best === undefined || source.length > best.length)) {
      best = source;
    } else {
      // not its prefix, or a shorter one
    }
  }
  return best;
}
