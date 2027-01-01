// A file's banners as the `banner` tool puts them in (tools/banner.ts), on lines alone: no process,
// no file. The model writes a marker with an ordinary edit,
//
//   <indent><prefix>@banner <text> [size=small|big] [font=<name>] [box=<design>]
//
// and the tool puts in its place the banner's source line and its drawing, every line with the
// marker's indent and comment prefix (`//`, `#`, `--`, ` *`…: a run of characters that are no
// letter, digit, space or @). In Markdown a marker without a prefix becomes a ```text block under
// an HTML comment, so the document shows only the banner; markers inside its fenced blocks are
// text, left as they are. The source line stays above the banner: the banner is found by it,
// drawn again from it or removed with it, and only when the lines under it have the shape of its
// drawing — the font's height in a frame or none, the font's and the frame's characters alone.

import type { BannerSpec, Drawing, Shape } from "./draw.ts";

/** At most this many characters of text, printable ASCII. */
export const BANNER_MAX_TEXT = 24;

/** At most this many columns wide, frame included (the indent and the prefix not). */
export const BANNER_MAX_COLUMNS = 100;

/** Drawn on one band: a banner never wraps. */
const UNWRAPPED = 10_000;

/** Where a banner's lines go: their indent and comment prefix, and whether they are a Markdown block. */
export type Place = { indent: string; prefix: string; fenced: boolean };

/** What draws: the kit's banners (draw.ts), or a test's. */
export type Drawer = {
  draw(spec: BannerSpec, width: number): Promise<Drawing>;
  shapes(spec: BannerSpec): AsyncIterable<Shape>;
};

/** A banner drawn, as the answer tells it: its text, what it is drawn in (`small`, a font), its frame, its size and lines (1-based, its source line first). */
export type DrawnBanner = { text: string; drawn_in: string; box?: string; row_count: number; column_count: number; first_line: number; last_line: number };

/** What the model is told of a change: the banners drawn, or the one removed (its lines as they were). */
export type BannerAnswer = { path: string; drawn: DrawnBanner[] } | { path: string; removed: { text: string; first_line: number; last_line: number } };

/** A file's lines changed: the new lines, the answer, the gate's lines. */
export type BannerChange = { lines: string[]; answer: BannerAnswer; gate: string[] };

/** A banner drawn at lines `from`–`to` (1-based), as the answer tells it. */
function drawnBanner(spec: BannerSpec, drawing: Drawing, from: number, to: number): DrawnBanner {
  return { text: spec.text, drawn_in: drawing.label, ...(spec.box !== undefined ? { box: spec.box } : {}), row_count: drawing.rows.length, column_count: drawing.columns, first_line: from, last_line: to };
}

const PREFIX = "[^\\p{L}\\p{N}\\s@]+[ \\t]*";
const MARKER = new RegExp(`^([ \\t]*)(${PREFIX})?@banner(?:[ \\t]+(.*))?$`, "u");
const SOURCE = new RegExp(`^([ \\t]*)(?:<!-- banner: (.*) -->|(${PREFIX})?banner: (.*))$`, "u");
const FENCE = /^[ \t]*(```|~~~)/;
const OPTION_KEYS = ["size", "font", "box"] as const;

export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

/** A marker's text and options: the options are its last words `key=value`, each once. */
export function parseSpec(rest: string): BannerSpec {
  const words = rest.trim().split(/[ \t]+/).filter((word) => word !== "");
  const options: Partial<Record<(typeof OPTION_KEYS)[number], string>> = {};
  let option = /^(size|font|box)=(\S+)$/.exec(words.at(-1) ?? "");
  while (option !== null) {
    const key = option[1] as (typeof OPTION_KEYS)[number];
    if (options[key] !== undefined) {
      throw new Error(`${key} is given twice`);
    } else {
      options[key] = option[2];
      words.pop();
      option = /^(size|font|box)=(\S+)$/.exec(words.at(-1) ?? "");
    }
  }
  if (words.length === 0) {
    throw new Error("a banner needs its text: @banner <text> [size=small|big] [font=<name>] [box=<design>]");
  } else {
    return { text: words.join(" "), ...options };
  }
}

/** The markers of a file's lines: each its line's index, place and spec (a broken one fails with its line). */
export function findMarkers(lines: readonly string[], markdown: boolean): { index: number; place: Place; spec: BannerSpec }[] {
  const markers: { index: number; place: Place; spec: BannerSpec }[] = [];
  let fence: string | undefined;
  lines.forEach((line, index) => {
    const opens = FENCE.exec(line)?.[1];
    if (markdown && fence !== undefined) {
      // inside a fenced block: text, until its fence closes
      fence = opens === fence ? undefined : fence;
    } else if (markdown && opens !== undefined) {
      fence = opens;
    } else {
      const marker = MARKER.exec(line);
      if (marker === null) {
        // no marker
      } else {
        const [, indent = "", prefix = "", rest = ""] = marker;
        try {
          markers.push({ index, place: { indent, prefix, fenced: markdown && prefix === "" }, spec: parseSpec(rest) });
        } catch (error) {
          throw new Error(`line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  });
  return markers;
}

/** The source line of a banner: its text and options, small when it names neither a size nor a font. */
export function sourceLine(place: Place, spec: BannerSpec): string {
  const options = [spec.font !== undefined ? `font=${spec.font}` : `size=${spec.size ?? "small"}`, ...(spec.box !== undefined ? [`box=${spec.box}`] : [])];
  const body = [spec.text, ...options].join(" · ");
  return place.fenced ? `${place.indent}<!-- banner: ${body} -->` : `${place.indent}${place.prefix}banner: ${body}`;
}

/** A source line's place and spec, or undefined for a line that is none. */
export function parseSourceLine(line: string): { place: Place; spec: BannerSpec } | undefined {
  const source = SOURCE.exec(line);
  if (source === null) {
    return undefined;
  } else {
    const [, indent = "", commented, prefix = "", plain] = source;
    const [text = "", ...options] = (commented ?? plain ?? "").split(" · ");
    const spec: BannerSpec = { text: text.trim() };
    for (const option of options) {
      const pair = /^(size|font|box)=(\S+)$/.exec(option.trim());
      if (pair === null || spec[pair[1] as (typeof OPTION_KEYS)[number]] !== undefined) {
        return undefined;
      } else {
        spec[pair[1] as (typeof OPTION_KEYS)[number]] = pair[2];
      }
    }
    return spec.text === "" ? undefined : { place: { indent, prefix: commented !== undefined ? "" : prefix, fenced: commented !== undefined }, spec };
  }
}

/** A banner's lines in its place: each row behind the indent and prefix, or a ```text block. */
export function blockLines(place: Place, rows: readonly string[]): string[] {
  if (place.fenced) {
    return [`${place.indent}\`\`\`text`, ...rows.map((row) => trimEnd(`${place.indent}${row}`)), `${place.indent}\`\`\``];
  } else {
    return rows.map((row) => trimEnd(`${place.indent}${place.prefix}${row}`));
  }
}

/**
 * The index of the first of the lines from `start` that a banner of this shape in this place
 * would not have; undefined when they are all as its.
 */
export function firstMisfit(lines: readonly string[], start: number, place: Place, shape: Shape): number | undefined {
  const base = place.fenced ? place.indent : `${place.indent}${place.prefix}`;
  const row = (line: string | undefined): boolean => {
    if (line === undefined) {
      return false;
    } else {
      const rest = line.startsWith(base) ? line.slice(base.length) : line === trimEnd(base) ? "" : undefined;
      return rest !== undefined && [...rest].every((char) => char === " " || shape.chars.has(char));
    }
  };
  const expected: ((line: string | undefined) => boolean)[] = [
    ...(place.fenced ? [(line: string | undefined) => line === `${place.indent}\`\`\`text`] : []),
    ...Array.from({ length: shape.rows }, () => row),
    ...(place.fenced ? [(line: string | undefined) => line === `${place.indent}\`\`\``] : []),
  ];
  const misfit = expected.findIndex((fits, offset) => !fits(lines[start + offset]));
  return misfit === -1 ? undefined : start + misfit;
}

/** How many lines a banner of this shape takes in this place. */
function blockLength(place: Place, shape: Shape): number {
  return shape.rows + (place.fenced ? 2 : 0);
}

/** The drawing of a spec within the limits, or why not. */
export async function checkedDrawing(drawer: Drawer, spec: BannerSpec): Promise<Drawing> {
  if (spec.text.length > BANNER_MAX_TEXT) {
    throw new Error(`"${spec.text}" is ${spec.text.length} characters: a banner's text is at most ${BANNER_MAX_TEXT}`);
  } else if (!/^[\x20-\x7e]+$/.test(spec.text)) {
    throw new Error(`"${spec.text}": a banner's text is printable ASCII only`);
  } else {
    const drawing = await drawer.draw(spec, UNWRAPPED);
    if (drawing.columns > BANNER_MAX_COLUMNS) {
      throw new Error(`"${spec.text}" in ${describe(spec, drawing)} is ${drawing.columns} columns wide: at most ${BANNER_MAX_COLUMNS} (a shorter text, size=small or no frame)`);
    } else {
      return drawing;
    }
  }
}

/** What a banner is drawn in, as the answer names it: `small`, `small, box stone`. */
function describe(spec: BannerSpec, drawing: Drawing): string {
  return spec.box !== undefined ? `${drawing.label}, box ${spec.box}` : drawing.label;
}

/** Every marker of a file's lines replaced by its source line and banner; none is a refusal. */
export async function placeMarkers(lines: readonly string[], shown: string, drawer: Drawer): Promise<BannerChange> {
  const markers = findMarkers(lines, isMarkdown(shown));
  if (markers.length === 0) {
    throw new Error(`${shown} has no @banner marker: write one with an ordinary edit, on a line of its own where the banner goes (\`// @banner Planner\`; in Markdown \`@banner Planner\`)`);
  } else {
    const drawn = [];
    for (const marker of markers) {
      try {
        drawn.push({ ...marker, drawing: await checkedDrawing(drawer, marker.spec) });
      } catch (error) {
        throw new Error(`line ${marker.index + 1} of ${shown}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const out: string[] = [];
    const answers: DrawnBanner[] = [];
    const gate = [`banner: ${shown}`];
    let next = 0;
    for (const { index, place, spec, drawing } of drawn) {
      out.push(...lines.slice(next, index));
      const from = out.length + 1;
      out.push(sourceLine(place, spec), ...blockLines(place, drawing.rows));
      answers.push(drawnBanner(spec, drawing, from, out.length));
      gate.push(`"${spec.text}" (${describe(spec, drawing)}) at line ${from}`);
      next = index + 1;
    }
    out.push(...lines.slice(next));
    return { lines: out, answer: { path: shown, drawn: answers }, gate };
  }
}

/** The banner whose source line is `line` (1-based) drawn again from it, or removed with it. */
export async function changeBanner(lines: readonly string[], shown: string, line: number, action: "render" | "remove", drawer: Drawer): Promise<BannerChange> {
  const index = line - 1;
  const source = parseSourceLine(lines[index] ?? "");
  if (source === undefined) {
    throw new Error(`line ${line} of ${shown} is not a banner's source line (\`<prefix>banner: <text> · size=…\`, in Markdown \`<!-- banner: … -->\`)`);
  } else {
    const { place, spec } = source;
    let found: number | undefined;
    let misfit: number | undefined;
    for await (const shape of drawer.shapes(spec)) {
      const at = firstMisfit(lines, index + 1, place, shape);
      if (at === undefined) {
        found = blockLength(place, shape);
        break;
      } else {
        misfit ??= at;
      }
    }
    if (found === undefined) {
      throw new Error(
        `the lines under line ${line} of ${shown} are not its banner (line ${(misfit ?? index + 1) + 1} differs from its drawing): a banner is drawn again or removed only on its own lines`,
      );
    } else {
      const end = index + found;
      switch (action) {
        case "render": {
          const drawing = await checkedDrawing(drawer, spec);
          const block = blockLines(place, drawing.rows);
          return {
            lines: [...lines.slice(0, index + 1), ...block, ...lines.slice(end + 1)],
            answer: { path: shown, drawn: [drawnBanner(spec, drawing, line, line + block.length)] },
            gate: [`banner: ${shown}`, `render "${spec.text}" (${describe(spec, drawing)}) at line ${line}`],
          };
        }
        case "remove":
          return {
            lines: [...lines.slice(0, index), ...lines.slice(end + 1)],
            answer: { path: shown, removed: { text: spec.text, first_line: line, last_line: end + 1 } },
            gate: [`banner: ${shown}`, `remove "${spec.text}" at line ${line}`],
          };
        default:
          throw new Error(`unknown action: ${String(action satisfies never)}`);
      }
    }
  }
}

function trimEnd(line: string): string {
  return line.replace(/\s+$/, "");
}
