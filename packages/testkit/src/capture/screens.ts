// Screens and their baselines (tests/fixtures/screens/): what the product shows is compared with
// what was reviewed and accepted, as text that is the same on every machine, and checked against
// the rules of layout. The values that change from run to run (temporary paths, ids, times, costs,
// sizes) are written as placeholders of the same width first.
//
//   TUI: the cell grid — each row's text and its runs of style (colors, bold, dim…).
//   Web: the page's accessibility snapshot (roles, names, text, states), the computed style of
//   each visible text (color, background, weight, style, decoration, opacity) and the boxes of its
//   labelled regions (sessions, transcript, panel…) in CSS pixels. Nothing of how a machine draws
//   text: no pixels.
//
// Every snapshot goes to the report (<screen>.json, what `harness-test screens --review` compares);
// a mismatch fails with its first different line; HARNESS_UPDATE_SCREENS=1 writes the snapshots as
// the baselines (after looking at them). The rules of layout are checked on every screen; a
// violation fails unless it is listed in known-issues.json (reviewed findings waiting for their
// fix). Each screen is also drawn into a PNG of the report: the sheet (index.html) shows them,
// the TUI's and the web's side by side, for looking at. It is a page, not one image of it: a
// picture of every screen at once is a bitmap of hundreds of megabytes, which a loaded machine's
// browser does not always survive.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Cell } from "#terminal/screen.ts";
import type { TerminalColors } from "#terminal/svg.ts";
import { screenPng } from "./rasterize.ts";

/** Values that change from run to run, each written as a placeholder of the same width. */
/**
 * A volatile value's pattern and its placeholder as wide as the value (the screen's picture draws
 * it); `compared`, where the value's very form depends on it (a size of 9.8K or 12K), a placeholder
 * of one form for the comparisons.
 */
const VOLATILE: [RegExp, (match: string) => string, ((match: string) => string)?][] = [
  // a stand's root (STAND_ROOT_WIDTH wide wherever the temporary directory is)
  // (its padding of dashes known, its random end may be cut short by a narrow screen)
  [/\/[\w./-]*?\/hs-(?:-+[A-Za-z0-9]{0,6}|[A-Za-z0-9]{6})/g, (root) => "~".repeat(root.length)],
  // a session workspace's directory (its date, time and session) and a task's log in it
  [/\b\d{4}-\d{2}-\d{2}--\d{2}-\d{2}--[0-9a-f]{8}-[0-9a-f-]{1,27}/g, (dir) => dir.replace(/[0-9a-f]/g, "x")],
  // a command's log directory (`<time>-<call>`), whole or cut short by a narrow screen
  [/\b\d{13}(?:-[A-Za-z0-9]{0,8})?(?![A-Za-z0-9])/g, (dir) => dir.replace(/[A-Za-z0-9]/g, "x")],
  // the rest of the workspace's session id on a row of its own (a narrow screen breaks the path there)
  [/(?<![\w/])[0-9a-f-]+(?=\/tasks\/)/g, (rest) => rest.replace(/[0-9a-f]/g, "x")],
  // the rest of a session id before a command's output on a row of its own (`harness output <session>/t3`)
  [/(?<![\w/])[0-9a-f-]+(?=\/[tb]\d+\b)/g, (rest) => rest.replace(/[0-9a-f]/g, "x")],
  // the session id of a command's output (`harness output <session>/t3`), whole or cut short by its row's end anywhere
  [/(?<=\bharness output )[0-9a-f][0-9a-f-]*/g, (id) => id.replace(/[0-9a-f]/g, "x")],
  // session ids, whole or cut short by a narrow screen
  [/\b[0-9a-f]{8}-[0-9a-f]{1,4}(?:-[0-9a-f-]*)?/g, (id) => id.replace(/[0-9a-f]/g, "x")],
  [/\ba\d+-[0-9a-f]{4}\b/g, (id) => id.replace(/-[0-9a-f]{4}$/, "-xxxx")],
  // dates, alone or an ISO time's (`2026-12-13T15:00:00.463Z`)
  [/\b\d{4}-\d{2}-\d{2}(?=\b|T\d)/g, () => "2000-01-01"],
  // a port the system gave (five digits everywhere)
  [/\b127\.0\.0\.1:\d{5}\b/g, () => "127.0.0.1:00000"],
  // times, whole or cut short by a narrow screen, with their milliseconds (never an address's end and its port)
  [/(?:(?<!\.)\b|(?<=\dT))\d{1,2}:\d{1,2}(:\d{0,2}(\.\d{1,3})?)?/g, (time) => time.replace(/\d/g, "0")],
  // spans of time: a loaded machine makes `0.4s` a `12.3s`, so compared as one form (never the end of
  // an id cut short: `…-29d`)
  [/(?<![\w-])\d+(\.\d+)?(ms|s|m|h|d)\b/g, (span) => span.replace(/\d/g, "0"), (span) => span.replace(/\d+/g, "0")],
  // a run's time cut short by a narrow column before its unit (`Took 1`, `Took 12.`, `Took 0.4`): compared
  // as one form (a whole one is a span of time above)
  [/(?<=\bTook )\d+(\.\d*)?(?![\d.]|ms|s|m|h|d)/g, (span) => span.replace(/\d/g, "0"), () => "0"],
  // a task's duration: in its YAML, in its end event's line (`· 0.2 s`)
  [/\bseconds: \d+/g, (span) => span.replace(/\d/g, "0"), (span) => span.replace(/\d+/g, "0")],
  // a command's output's times (output-view.ts: `wall_time_seconds: 1.8`, `quiet_seconds: 12`)
  // (`0`, `0.4`, `12.3` alike: compared as one form)
  [/\b(?:wall_time|quiet)_seconds: \d+(\.\d+)?/g, (span) => span.replace(/\d/g, "0"), (span) => span.replace(/\d+(\.\d+)?$/, "0")],
  [/\b\d+\.\d+ s\b/g, (span) => span.replace(/\d/g, "0"), (span) => span.replace(/\d+/g, "0")],
  [/\$\d+\.\d+/g, (cost) => cost.replace(/\d/g, "0")],
  // a context's size and share (magic-context's `mc: 9.8K (12%)`): its form changes with its value, so compared as one form
  [/\b\d+(\.\d+)?[KkMm]?\s?\(\d+%\)/g, (size) => size.replace(/\d/g, "0"), (size) => size.replace(/\d+(\.\d+)?/g, "00")],
  [/\b\d{1,3}%/g, (share) => share.replace(/\d/g, "0"), () => "00%"],
  // (a task's lines are its command's: compared as they are)
  [/\b\d+ (tokens?|entries|records)\b/g, (count) => count.replace(/\d/g, "0")],
  // the spinner of a run going on (client/spinner.ts SPINNER_FRAMES): its frame is the moment's
  [/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g, () => "⠋"],
];

/** The text with its volatile values as placeholders: `compared` (the default), or as `drawn`, each placeholder as wide as its value. */
export function normalizeText(text: string, form: "compared" | "drawn" = "compared"): string {
  return VOLATILE.reduce((current, [pattern, drawn, compared]) => current.replace(pattern, form === "compared" && compared !== undefined ? compared : drawn), text);
}

/** The cells with their volatile values as placeholders (each placeholder as wide as its value): what the screen's picture draws. */
function normalizeCells(cells: Cell[][]): Cell[][] {
  return cells.map((row) => drawnRow(row, (text) => normalizeText(text, "drawn")));
}

/** A row's cells with their text written anew by `write`, which keeps its width: each cell its own characters of it. */
function drawnRow(row: Cell[], write: (text: string) => string): Cell[] {
  const texts = row.map((cell) => (cell.width === 0 ? "" : cell.chars === "" ? " " : cell.chars));
  const written = write(texts.join(""));
  let at = 0;
  return row.map((cell, index) => {
    const length = texts[index]?.length ?? 0;
    const chars = written.slice(at, at + length);
    at += length;
    return cell.width === 0 || cell.chars === "" ? cell : { ...cell, chars };
  });
}

/**
 * A row with its values of a changing form (`compared` placeholders) in one form: the cells of such
 * a value give way to its placeholder's, each in the style of the value's first cell, so the row's
 * text and its style runs compare whatever the value's width. The row keeps its columns: the
 * difference is made up in the first gap after the value (comparedCells), else at the row's end — a
 * placeholder narrower than its value (`12.3s` as `0.0s`) leaves cells there, in the style of the
 * row's last cell, as a wider one takes them.
 */
function comparedRow(row: Cell[]): Cell[] {
  const compared = comparedCells(row);
  const last = row.at(-1);
  if (last === undefined || compared.length === row.length) {
    return compared;
  } else if (compared.length < row.length) {
    return [...compared, ...Array.from({ length: row.length - compared.length }, () => last)];
  } else {
    return compared.slice(0, row.length);
  }
}

/**
 * The row's cells with each value of a changing form as its placeholder's cells. What the placeholder
 * is narrower or wider than its value is made up in the first gap after it (two blank cells or more of
 * one style: the space before the next column), so what stands after the gap keeps its column whatever
 * the value's width (the panel beside magic-context's `mc: 9.8K (12%)` or `mc: 11K (5%)`). A gap too
 * short to give the cells back, or none, passes the difference on: to the next gap, at last to the
 * row's end (comparedRow).
 */
function comparedCells(row: Cell[]): Cell[] {
  // every pattern in normalizeText's order: a value one hides (an id's digits) is never read by a later one as its own (a span of time)
  return VOLATILE.reduce((current, [pattern, drawn, compared]) => {
    if (compared === undefined) {
      return drawnRow(current, (text) => text.replace(pattern, drawn)); // a placeholder as wide as its value: the cells stay, their characters hidden
    } else {
      const texts = current.map((cell) => (cell.width === 0 ? "" : cell.chars === "" ? " " : cell.chars));
      const starts: number[] = [];
      texts.reduce((at, text) => (starts.push(at), at + text.length), 0);
      const cellAt = (offset: number): number => starts.findLastIndex((start) => start <= offset);
      const next: Cell[] = [];
      let from = 0;
      let owed = 0; // cells the placeholders took (positive) or left (negative), not yet made up in a gap
      for (const match of texts.join("").matchAll(new RegExp(pattern.source, pattern.flags))) {
        const first = cellAt(match.index);
        const end = cellAt(match.index + match[0].length - 1) + 1;
        const style = current[first] as Cell;
        const placeholder = [...compared(match[0])].map((chars) => ({ ...style, chars, width: 1 }));
        const between = madeUp(current.slice(from, first), owed);
        next.push(...between.cells, ...placeholder);
        owed = between.owed + placeholder.length - (end - first);
        from = end;
      }
      next.push(...madeUp(current.slice(from), owed).cells);
      return next;
    }
  }, row);
}

/** The cells with `owed` cells taken from (positive) or given to (negative) their first gap that can; `owed` what is left. */
function madeUp(cells: Cell[], owed: number): { cells: Cell[]; owed: number } {
  if (owed === 0) {
    return { cells, owed };
  } else {
    const blank = (cell: Cell | undefined): boolean => cell !== undefined && cell.width === 1 && (cell.chars === " " || cell.chars === "");
    const styled = (cell: Cell): string => [cell.fg, cell.bg, cell.bold, cell.dim, cell.italic, cell.underline, cell.inverse, cell.strikethrough].join("/");
    for (let start = 0; start < cells.length; ) {
      let end = start;
      while (blank(cells[end]) && styled(cells[end] as Cell) === styled(cells[start] as Cell)) {
        end += 1;
      }
      if (end - start >= Math.max(2, owed + 1)) {
        const gap = cells[start] as Cell;
        const kept = owed > 0 ? cells.slice(start + owed, end) : [...cells.slice(start, end), ...Array.from({ length: -owed }, () => gap)];
        return { cells: [...cells.slice(0, start), ...kept, ...cells.slice(end)], owed: 0 };
      } else {
        start = Math.max(end, start + 1); // no gap here that can make it up
      }
    }
    return { cells, owed };
  }
}

/** A TUI screen as compared: each row's normalized text and its style runs (`style*count`). */
export type GridSnapshot = { columns: number; rows: string[]; styles: string[] };

export function gridSnapshot(screen: Cell[][]): GridSnapshot {
  const cells = screen.map(comparedRow);
  // a struck cell's mark after the rest: the styles of cells without it read as they always did
  const styleOf = (cell: Cell): string => [cell.fg ?? "-", cell.bg ?? "-", cell.bold ? "b" : "", cell.dim ? "d" : "", cell.italic ? "i" : "", cell.underline ? "u" : "", cell.inverse ? "r" : ""].join("/") + (cell.strikethrough ? "/s" : "");
  return {
    columns: screen[0]?.length ?? 0,
    rows: cells.map((row) => normalizeText(row.map((cell) => (cell.width === 0 ? "" : cell.chars === "" ? " " : cell.chars)).join("")).replace(/\s+$/, "")),
    styles: cells.map((row) => {
      const runs: string[] = [];
      let last = "";
      let count = 0;
      for (const cell of row) {
        const style = styleOf(cell);
        if (style === last) {
          count += 1;
        } else {
          if (count > 0) {
            runs.push(`${last}*${count}`);
          } else {
            // the row's first cell
          }
          last = style;
          count = 1;
        }
      }
      runs.push(`${last}*${count}`);
      return runs.join(" ");
    }),
  };
}

/** The rules of layout on a TUI screen: closed frames, nothing a program forgot to format. */
export function tuiRules(snapshot: GridSnapshot): string[] {
  const problems: string[] = [];
  const rows = snapshot.rows.map((row) => [...row]);
  rows.forEach((row, y) => {
    row.forEach((char, x) => {
      if (char === "╭") {
        const right = row.indexOf("╮", x + 1);
        const bottom = rows.findIndex((candidate, index) => index > y && candidate[x] === "╰");
        if (right === -1) {
          problems.push(`frame: the corner ╭ at ${x},${y} has no ╮ on its row`);
        } else if (bottom === -1) {
          problems.push(`frame: the corner ╭ at ${x},${y} has no ╰ under it`);
        } else if (rows[bottom]?.[right] !== "╯") {
          problems.push(`frame: the frame from ${x},${y} to ${right},${bottom} has no ╯`);
        } else {
          for (let side = y + 1; side < bottom; side += 1) {
            if (rows[side]?.[x] !== "│" || rows[side]?.[right] !== "│") {
              problems.push(`frame: the frame from ${x},${y} to ${right},${bottom} is broken at row ${side}`);
              break;
            } else {
              // its sides go on
            }
          }
        }
      } else {
        // not a frame's corner
      }
    });
  });
  const text = snapshot.rows.join("\n");
  for (const leak of ["undefined", "NaN", "[object Object]"]) {
    if (text.includes(leak)) {
      problems.push(`text: "${leak}" on the screen`);
    } else {
      // not there
    }
  }
  return problems;
}

/** The rules of layout on a page: nothing wider than the window, text readable against its background (WCAG AA). */
export async function webRules(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      problems.push(`overflow: the page is ${document.documentElement.scrollWidth}px wide in a ${window.innerWidth}px window`);
    } else {
      // it fits
    }
    const parse = (color: string): [number, number, number, number] | undefined => {
      const match = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(color);
      return match !== null ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] !== undefined ? Number(match[4]) : 1] : undefined;
    };
    const luminance = ([r, g, b]: [number, number, number, number]): number => {
      const channel = (value: number): number => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const background = (element: Element | null): [number, number, number, number] => {
      for (let current = element; current !== null; current = current.parentElement) {
        const color = parse(getComputedStyle(current).backgroundColor);
        if (color !== undefined && color[3] > 0.5) {
          return color;
        } else {
          // transparent: the parent's shows
        }
      }
      return [0, 0, 0, 1];
    };
    const seen = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const element = node.parentElement;
      const text = (node.textContent ?? "").trim();
      if (element === null || text === "" || element.getClientRects().length === 0) {
        continue; // no visible text
      } else {
        const style = getComputedStyle(element);
        const fg = parse(style.color);
        if (fg === undefined || Number(style.opacity) === 0 || style.visibility === "hidden") {
          continue;
        } else {
          const bg = background(element);
          const [light, dark] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
          const ratio = (light + 0.05) / (dark + 0.05);
          const large = Number.parseFloat(style.fontSize) >= 24 || (Number.parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
          const needed = large ? 3 : 4.5;
          const key = `${style.color} on ${getComputedStyle(element).backgroundColor}`;
          if (ratio < needed && !seen.has(key)) {
            seen.add(key);
            problems.push(`contrast: ${ratio.toFixed(2)} < ${needed} for "${text.slice(0, 24)}" (${style.color} on rgb(${bg.slice(0, 3).join(", ")}))`);
          } else {
            // readable, or this pair is reported already
          }
        }
      }
    }
    return problems;
  });
}

/**
 * The page's volatile values written as placeholders, so its pixels compare between runs; what it
 * wrote, each text as it was and as it is now, for restorePage.
 */
async function normalizePage(page: Page): Promise<[string, string][]> {
  const texts = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      found.push(node.textContent ?? "");
    }
    return found;
  });
  // each text as normalizeText writes it (the same placeholders as the snapshots'), written back where it is still that text
  const pairs = texts.map((text): [string, string] => [text, normalizeText(text)]);
  await page.evaluate((pairs: [string, string][]) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let index = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode(), index += 1) {
      const [was, is] = pairs[index] ?? ["", ""];
      if (node.textContent === was && was !== is) {
        node.textContent = is;
      } else {
        // nothing volatile here, or drawn anew since
      }
    }
    for (const field of document.querySelectorAll("textarea, input")) {
      (field as HTMLInputElement).style.caretColor = "transparent";
    }
  }, pairs);
  return pairs;
}

/**
 * The page's own texts back where normalizePage wrote placeholders (and its fields' caret), so the
 * next screen of the page reads what it shows, whichever screen was taken before it.
 */
async function restorePage(page: Page, pairs: [string, string][]): Promise<void> {
  await page.evaluate((pairs: [string, string][]) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let index = 0;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode(), index += 1) {
      const [was, is] = pairs[index] ?? ["", ""];
      if (node.textContent === is && was !== is) {
        node.textContent = was;
      } else {
        // nothing written here, or drawn anew since
      }
    }
    for (const field of document.querySelectorAll("textarea, input")) {
      (field as HTMLInputElement).style.caretColor = "";
    }
  }, pairs);
}

/**
 * A visible text's line of the snapshot's styles: its text (masked whole, then cut: a value the cut
 * would split, a workspace's date, is masked all the same) and its style's fields.
 */
export function styleLine([text, ...style]: string[]): string {
  return [normalizeText(text ?? "").slice(0, 60), ...style].join(" │ ");
}

/** A page as compared: its accessibility snapshot, its visible texts' styles, its labelled regions' boxes; a line each. */
export type PageSnapshot = { aria: string[]; styles: string[]; regions: string[] };

/** What the page shows, as text that is the same wherever it is drawn (its volatile values as placeholders). */
/** How many times a page's snapshot is taken again before it counts as settled anyway. */
const SETTLE_TRIES = 50;

/** The page's snapshot once two of them, two frames apart, are the same. */
async function settledSnapshot(page: Page): Promise<PageSnapshot> {
  let snapshot = await pageSnapshot(page);
  for (let tries = 0; tries < SETTLE_TRIES; tries += 1) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const again = await pageSnapshot(page);
    if (JSON.stringify(again) === JSON.stringify(snapshot)) {
      return again;
    } else {
      snapshot = again; // still changing
    }
  }
  return snapshot;
}

export async function pageSnapshot(page: Page): Promise<PageSnapshot> {
  const aria = (await page.locator("body").ariaSnapshot()).split("\n").map((line) => normalizeText(line));
  const drawn = await page.evaluate(() => {
    const background = (element: Element | null): string => {
      for (let current = element; current !== null; current = current.parentElement) {
        const color = getComputedStyle(current).backgroundColor;
        const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(color)?.[1];
        if (color !== "transparent" && (alpha === undefined || Number(alpha) > 0.5)) {
          return color;
        } else {
          // transparent: the parent's shows
        }
      }
      return "none";
    };
    const styles: string[][] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const element = node.parentElement;
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (element === null || text === "" || element.getClientRects().length === 0) {
        continue; // no visible text
      } else {
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || Number(style.opacity) === 0) {
          continue;
        } else {
          styles.push([text, style.color, background(element), style.fontWeight, style.fontStyle, style.textDecorationLine, style.opacity]);
        }
      }
    }
    // the page's frame: its labelled regions outside any scrolled content (whose boxes follow how
    // its text wraps, which differs between machines)
    const scrolled = (element: Element): boolean => {
      for (let current = element.parentElement; current !== null; current = current.parentElement) {
        if (["auto", "scroll"].includes(getComputedStyle(current).overflowY)) {
          return true;
        } else {
          // not a scroll container
        }
      }
      return false;
    };
    const controls = new Set(["button", "link", "textbox", "img", "tab", "menuitem", "switch", "checkbox"]);
    const regions: string[] = [];
    for (const element of document.querySelectorAll("[aria-label]")) {
      const box = element.getBoundingClientRect();
      const control = controls.has(element.getAttribute("role") ?? "") || ["INPUT", "TEXTAREA", "BUTTON", "A"].includes(element.tagName);
      if (control || box.width === 0 || box.height === 0 || scrolled(element)) {
        continue; // a control, not shown, or inside scrolled content
      } else {
        regions.push(`${element.getAttribute("aria-label") ?? ""} │ ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}×${Math.round(box.height)}`);
      }
    }
    return { styles, regions };
  });
  return { aria, styles: drawn.styles.map(styleLine), regions: drawn.regions.map((line) => normalizeText(line)) };
}

/** Where two page snapshots first differ: the section, the line, what it was and what it is. */
function pageDifference(before: PageSnapshot, now: PageSnapshot): string {
  for (const section of ["aria", "styles", "regions"] as const) {
    const [was, is] = [before[section] ?? [], now[section]];
    const line = Array.from({ length: Math.max(was.length, is.length) }, (_, index) => index).find((index) => was[index] !== is[index]);
    if (line !== undefined) {
      return `differs from its baseline in its ${section} at line ${line + 1}\n  was: ${was[line] ?? "(no line)"}\n  now: ${is[line] ?? "(no line)"}`;
    } else {
      // this section is as reviewed
    }
  }
  return "differs from its baseline in its form only";
}

type Shot = { name: string; client: "tui" | "web"; png: string; problems: string[]; changed: boolean };

export type ScreenBookOptions = {
  /** The baselines' directory (tests/fixtures/screens/<suite>). */
  baselines: string;
  /** Where this run's screens, differences and the sheet go. */
  report: string;
  update?: boolean;
  /** The terminal the TUI's screens are drawn in (its own colors where a cell has none). */
  terminal?: TerminalColors;
};

export class ScreenBook {
  private readonly options: ScreenBookOptions;
  private readonly shots: Shot[] = [];
  private readonly known: Set<string>;

  constructor(options: ScreenBookOptions) {
    this.options = options;
    mkdirSync(options.report, { recursive: true });
    mkdirSync(options.baselines, { recursive: true });
    const knownFile = join(options.baselines, "known-issues.json");
    this.known = new Set(existsSync(knownFile) ? (JSON.parse(readFileSync(knownFile, "utf8")) as string[]).map((known) => normalizeText(known)) : []);
  }

  private get updating(): boolean {
    return this.options.update ?? process.env.HARNESS_UPDATE_SCREENS === "1";
  }

  /** A TUI screen: compared with its baseline, checked by the rules, drawn for the sheet. */
  async tui(name: string, cells: Cell[][]): Promise<void> {
    const snapshot = gridSnapshot(cells);
    const file = `${name}.tui`;
    const png = join(this.options.report, `${file}.png`);
    writeFileSync(png, await screenPng(normalizeCells(cells), this.options.terminal));
    const compared = this.compare(file, snapshot, (before: GridSnapshot) => {
      const rows = snapshot.rows.flatMap((row, index) => (row !== before.rows[index] || snapshot.styles[index] !== before.styles[index] ? [index] : []));
      const first = rows[0];
      // the first row that differs: its text, and its styles where the text is the same
      const shown =
        first === undefined
          ? ""
          : before.rows[first] !== snapshot.rows[first]
            ? `\n  was: ${before.rows[first] ?? ""}\n  now: ${snapshot.rows[first] ?? ""}`
            : `\n  text: ${snapshot.rows[first] ?? ""}\n  styles were: ${before.styles[first] ?? ""}\n  styles now:  ${snapshot.styles[first] ?? ""}`;
      return `differs from its baseline in rows ${rows.slice(0, 12).join(", ")}${rows.length > 12 ? "…" : ""}${shown}`;
    });
    this.shots.push({ name, client: "tui", png, problems: [...compared.problems, ...this.unknown(file, tuiRules(snapshot))], changed: compared.changed });
  }

  /** A web page: its snapshot compared with the baseline, its layout checked, drawn for the sheet. */
  async web(name: string, page: Page): Promise<void> {
    // the snapshot from the page's own text (each volatile value by its own placeholder), then the
    // picture and the rules of layout on its placeholders, then its own texts back; the page settled
    // first: the same snapshot two frames apart (a resize's scroll events still on their way change
    // what a list shows, e.g. its Jump to latest)
    const snapshot = await settledSnapshot(page);
    const masked = await normalizePage(page);
    const file = `${name}.web`;
    const png = join(this.options.report, `${file}.png`);
    writeFileSync(png, await page.screenshot({ animations: "disabled", caret: "hide" }));
    const broken = await webRules(page);
    await restorePage(page, masked);
    const compared = this.compare(file, snapshot, (before: PageSnapshot) => pageDifference(before, snapshot));
    this.shots.push({ name, client: "web", png, problems: [...compared.problems, ...this.unknown(file, broken)], changed: compared.changed });
  }

  /**
   * A snapshot against its baseline (`<file>.json`): written to the report always, as the baseline
   * when updating or when there is none; `difference` says how it differs from the baseline.
   */
  private compare<T>(file: string, snapshot: T, difference: (before: T) => string): { problems: string[]; changed: boolean } {
    const baseline = join(this.options.baselines, `${file}.json`);
    const actual = `${JSON.stringify(snapshot, null, 1)}\n`;
    writeFileSync(join(this.options.report, `${file}.json`), actual);
    if (this.updating) {
      writeFileSync(baseline, actual);
      return { problems: [], changed: false };
    } else if (!existsSync(baseline)) {
      writeFileSync(baseline, actual);
      return { problems: [`${file}: no baseline yet (written: look at it and commit it)`], changed: false };
    } else if (readFileSync(baseline, "utf8") !== actual) {
      return { problems: [`${file}: ${difference(JSON.parse(readFileSync(baseline, "utf8")) as T)}`], changed: true };
    } else {
      return { problems: [], changed: false };
    }
  }

  /** Rules broken on this run's screens (accepted as known when the baselines are written). */
  private readonly broken: string[] = [];

  private unknown(file: string, found: string[]): string[] {
    // named with their volatile values as placeholders (a spinner's frame is the moment's), as the known ones are read
    const named = found.map((problem) => normalizeText(`${file}: ${problem}`));
    this.broken.push(...named);
    return this.updating ? [] : named.filter((problem) => !this.known.has(problem));
  }

  /** Every problem of the run: differences from the baselines and rules broken that are not known. */
  problems(): string[] {
    return this.shots.flatMap((shot) => shot.problems);
  }

  /** The sheet: every screen by name, the TUI's and the web's side by side (index.html, their PNGs beside it). */
  sheet(title: string): { html: string } {
    const names = [...new Set(this.shots.map((shot) => shot.name))];
    const cell = (shot: Shot | undefined): string =>
      shot === undefined ? "<td></td>" : `<td class="${shot.changed ? "changed" : ""}"><img src="${shot.png}" style="max-width:900px"><ul>${shot.problems.map((problem) => `<li>${problem.replace(/</g, "&lt;")}</li>`).join("")}</ul></td>`;
    const html = `<!doctype html><meta charset="utf-8"><title>${title}</title><style>
body{background:#111;color:#ddd;font:13px sans-serif}td{vertical-align:top;padding:8px}h2{font-size:14px}.changed{outline:3px solid #e33}li{color:#f88}</style>
<h1>${title}</h1><table>${names
      .map((name) => `<tr><th colspan="2"><h2>${name}</h2></th></tr><tr>${cell(this.shots.find((shot) => shot.name === name && shot.client === "tui"))}${cell(this.shots.find((shot) => shot.name === name && shot.client === "web"))}</tr>`)
      .join("")}</table>`;
    const htmlFile = join(this.options.report, "index.html");
    writeFileSync(htmlFile, html);
    if (this.updating) {
      // the baselines written are accepted with the rules they break: known issues, each waiting for its fix
      writeFileSync(join(this.options.baselines, "known-issues.json"), `${JSON.stringify([...new Set(this.broken)].sort(), null, 2)}\n`);
    } else {
      // the known issues stay as reviewed
    }
    return { html: htmlFile };
  }
}
