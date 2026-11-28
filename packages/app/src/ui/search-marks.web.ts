// A search's marks on the page, drawn by the browser over the transcript's text (the CSS Custom
// Highlight API, no change to the rows): the text where the query occurs on the theme's violet
// background (`customMessageBg`), each occurrence in `accent` with the line's background as its
// text. The current match's line is put in the middle of the transcript.

import { occurrences } from "#client/workbench/search.ts";
import type { SearchView } from "#client/workbench/workbench.ts";

type HighlightRegistry = { set(name: string, highlight: unknown): void; delete(name: string): void };
type HighlightClass = new (...ranges: Range[]) => { priority: number };

const STYLE_ID = "harness-search-marks";

function registry(): { highlights: HighlightRegistry; Highlight: HighlightClass } | undefined {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: HighlightClass }).Highlight;
  return css?.highlights !== undefined && Highlight !== undefined ? { highlights: css.highlights, Highlight } : undefined;
}

function style(colors: { line: string; hit: string }): void {
  const text = `::highlight(harness-search-line){background-color:${colors.line}}::highlight(harness-search-hit){background-color:${colors.hit};color:${colors.line}}`;
  const existing = document.getElementById(STYLE_ID);
  if (existing !== null) {
    existing.textContent = text;
  } else {
    const element = document.createElement("style");
    element.id = STYLE_ID;
    element.textContent = text;
    document.head.appendChild(element);
  }
}

/** The text nodes of a row's element. */
function textNodes(element: Element): Text[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    nodes.push(node as Text);
  }
  return nodes;
}

/** Marks the matching rows drawn under `root` (rows carry `data-search-key`); clears the marks without a search. */
export function paintSearch(root: unknown, search: SearchView | undefined, colors: { line: string; hit: string }): void {
  const api = registry();
  if (api === undefined) {
    return; // a browser without the highlight API: the bar and the counts still show
  } else if (!(root instanceof Element) || search === undefined || search.matcher.query === "") {
    api.highlights.delete("harness-search-line");
    api.highlights.delete("harness-search-hit");
  } else {
    style(colors);
    const lines: Range[] = [];
    const hits: Range[] = [];
    for (const row of root.querySelectorAll("[data-search-key]")) {
      if (!search.matching.has((row as HTMLElement).dataset.searchKey ?? "")) {
        continue; // no match in this row
      } else {
        for (const node of textNodes(row)) {
          const found = occurrences(node.data, search.matcher);
          if (found.length > 0) {
            const line = document.createRange();
            line.selectNodeContents(node);
            lines.push(line);
            for (const occurrence of found) {
              const hit = document.createRange();
              hit.setStart(node, occurrence.start);
              hit.setEnd(node, occurrence.end);
              hits.push(hit);
            }
          } else {
            // no occurrence in this text
          }
        }
      }
    }
    const lineMarks = new api.Highlight(...lines);
    const hitMarks = new api.Highlight(...hits);
    hitMarks.priority = 1;
    api.highlights.set("harness-search-line", lineMarks);
    api.highlights.set("harness-search-hit", hitMarks);
  }
}

/**
 * Moves the scroll of `scroller` so the first occurrence in the row `key` (the row itself when none
 * is drawn) is in its middle; the browser stops at the ends. False when the row is not drawn yet.
 */
export function centerMatch(scroller: unknown, root: unknown, key: string, search: SearchView): boolean {
  if (!(scroller instanceof HTMLElement) || !(root instanceof Element)) {
    return false;
  } else {
    const rows = [...root.querySelectorAll(`[data-search-key="${CSS.escape(key)}"]`)];
    if (rows.length === 0) {
      return false;
    } else {
      let rect: DOMRect | undefined;
      for (const row of rows) {
        for (const node of textNodes(row)) {
          const found = occurrences(node.data, search.matcher)[0];
          if (found !== undefined && rect === undefined) {
            const range = document.createRange();
            range.setStart(node, found.start);
            range.setEnd(node, found.end);
            rect = range.getBoundingClientRect();
          } else {
            // looking further, or found
          }
        }
      }
      const target = rect ?? (rows[0] as Element).getBoundingClientRect();
      const frame = scroller.getBoundingClientRect();
      scroller.scrollTop += target.top + target.height / 2 - (frame.top + frame.height / 2);
      return true;
    }
  }
}
