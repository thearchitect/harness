// A search's marks on a transcript line drawn already (ANSI kept): the line on the theme's violet
// background (`customMessageBg`) where the query occurs, each occurrence in `accent` with the line's
// background as its text, bold; the current match's bar (`▌`, `accent`) in the line's first column.
// Occurrences are found in the line's visible text, by the search's rule (search.ts).

import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { occurrences, type Matcher } from "#client/workbench/search.ts";

/** Escape sequences in a drawn line: CSI (colors, styles), OSC (links), APC (pi-tui's markers). */
const ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b_[^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function visibleText(line: string): string {
  return line.replace(ESCAPE, "");
}

export type SearchColors = { lineBg: string; occurrence: string; bar: string };

/** The marks' colors from the theme: a background token, `accent` as a background, the bar. */
export function searchColors(theme: Theme): SearchColors {
  const lineBg = theme.getBgAnsi("customMessageBg");
  const accent = theme.getFgAnsi("accent");
  return {
    lineBg,
    // accent's color as a background, the line's background as the text's color
    occurrence: `${accent.replace("[38;", "[48;")}${lineBg.replace("[48;", "[38;")}\x1b[1m`,
    bar: accent,
  };
}

/**
 * An SGR sequence without what it says of the background (a block's own background, 49): on a
 * marked line the violet stands. The rest (colors of the text, bold, resets) is kept; undefined when
 * nothing is left.
 */
function withoutBackground(sgr: string): { sequence: string | undefined; touched: boolean } {
  const params = sgr.slice(2, -1).split(";");
  const kept: string[] = [];
  let touched = params.length === 1 && params[0] === "";
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index] ?? "";
    const code = Number(param.split(":")[0]);
    if (code === 48 && !param.includes(":")) {
      // 48;5;n or 48;2;r;g;b
      index += params[index + 1] === "5" ? 2 : params[index + 1] === "2" ? 4 : 0;
      touched = true;
    } else if (code === 48 || code === 49 || (code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      touched = true;
    } else {
      touched ||= code === 0;
      kept.push(param);
    }
  }
  return { sequence: kept.length > 0 ? `\x1b[${kept.join(";")}m` : undefined, touched };
}

/** Whether an SGR sequence is a full reset (what was set before it no longer holds). */
function fullReset(sgr: string): boolean {
  const params = sgr.slice(2, -1);
  return params === "" || params === "0";
}

/**
 * The line with the search's marks, `width` columns; undefined when the query does not occur in it
 * (and no bar is asked for).
 */
export function paintLine(line: string, width: number, matcher: Matcher, colors: SearchColors, bar: boolean): string | undefined {
  const found = occurrences(visibleText(line), matcher);
  if (found.length === 0 && !bar) {
    return undefined;
  } else {
    const background = found.length > 0 ? colors.lineBg : "";
    let out = background;
    let active: string[] = [];
    let index = 0;
    let next = 0;
    let inside = false;
    let first = true;
    const restore = (): string => `\x1b[0m${background}${active.join("")}`;
    let last = 0;
    const emitText = (text: string): void => {
      for (const char of Array.from(text)) {
        const occurrence = found[next];
        if (!inside && occurrence !== undefined && index === occurrence.start) {
          out += colors.occurrence;
          inside = true;
        } else {
          // within or outside an occurrence as before
        }
        if (first && bar && char === " ") {
          out += `${colors.bar}\u258c${inside ? colors.occurrence : restore()}`;
        } else {
          out += char;
        }
        first = false;
        index += char.length;
        if (inside && occurrence !== undefined && index >= occurrence.end) {
          out += restore();
          inside = false;
          next += 1;
        } else {
          // the occurrence goes on, or none here
        }
      }
    };
    for (const match of line.matchAll(ESCAPE)) {
      emitText(line.slice(last, match.index));
      const sequence = match[0];
      if (sequence.startsWith("\x1b[") && sequence.endsWith("m")) {
        const kept = background !== "" ? withoutBackground(sequence) : { sequence, touched: false };
        active = fullReset(sequence) ? [] : kept.sequence !== undefined ? [...active, kept.sequence] : active;
        if (inside) {
          // the occurrence keeps its own colors; the sequence holds again after it
        } else {
          out += kept.sequence ?? "";
          out += kept.touched ? background : "";
        }
      } else {
        out += sequence; // a link, a marker
      }
      last = match.index + sequence.length;
    }
    emitText(line.slice(last));
    const shown = visibleWidth(line);
    return `${out}${shown < width ? " ".repeat(width - shown) : ""}\x1b[0m`;
  }
}

/** A short label at the end of a line (cut first where the line is full), on the violet background. */
export function withLabel(line: string, width: number, label: string, theme: Theme): string {
  const tag = ` ${label} `;
  const room = Math.max(0, width - visibleWidth(tag));
  return `${truncateToWidth(line, room, "")}\x1b[0m${theme.bg("customMessageBg", theme.fg("accent", tag))}`;
}
