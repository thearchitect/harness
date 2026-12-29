// Screen captures of a terminal: the cell grid becomes HTML (one span per run of equal style, a
// monospace font, the cells' own colors), and the bundle's browser draws it into a PNG. The text
// and the ANSI go next to it (screen.txt, screen.ansi): captures are for people reviewing a run;
// test verdicts never depend on pixels.

import { readFileSync } from "node:fs";
import { browserFonts } from "#extension/browser/host.ts";
import type { Cell } from "../drivers/terminal.ts";
import { watched } from "../watchdog.ts";

/** The terminal's own colors where a cell has none: a dark terminal's, or a light one's (the light theme is for a light terminal). */
export type TerminalColors = { fg: string; bg: string };
export const DARK_TERMINAL: TerminalColors = { fg: "#d4d4d4", bg: "#1e1e1e" };
export const LIGHT_TERMINAL: TerminalColors = { fg: "#1f2328", bg: "#ffffff" };

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function style(cell: Cell, colors: TerminalColors): string {
  const fg = cell.inverse ? (cell.bg ?? colors.bg) : (cell.fg ?? colors.fg);
  const bg = cell.inverse ? (cell.fg ?? colors.fg) : cell.bg;
  return [
    `color:${fg}`,
    bg !== undefined ? `background:${bg}` : "",
    cell.bold ? "font-weight:bold" : "",
    cell.italic ? "font-style:italic" : "",
    cell.dim ? "opacity:.6" : "",
    cell.underline || cell.strikethrough ? `text-decoration:${[cell.underline ? "underline" : "", cell.strikethrough ? "line-through" : ""].filter((line) => line !== "").join(" ")}` : "",
  ]
    .filter((part) => part !== "")
    .join(";");
}

/** The grid as an HTML page: every row exactly `columns` cells wide (wide glyphs take two). */
export function gridHtml(grid: Cell[][], options: { fontFamily?: string; fontSize?: number; colors?: TerminalColors } = {}): string {
  const colors = options.colors ?? DARK_TERMINAL;
  const rows = grid.map((row) => {
    let html = "";
    let run = "";
    let runStyle = "";
    for (const cell of row) {
      if (cell.width === 0) {
        continue; // the second half of a wide glyph
      } else {
        const cellStyle = style(cell, colors);
        const chars = cell.chars === "" ? " " : cell.chars;
        const text = cell.width === 2 ? `<span class="w">${escape(chars)}</span>` : escape(chars);
        if (cellStyle === runStyle) {
          run += text;
        } else {
          html += run !== "" ? `<span style="${runStyle}">${run}</span>` : "";
          run = text;
          runStyle = cellStyle;
        }
      }
    }
    html += run !== "" ? `<span style="${runStyle}">${run}</span>` : "";
    return `<div class="r">${html}</div>`;
  });
  const size = options.fontSize ?? 14;
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:${colors.bg}}
.s{display:inline-block;padding:4px;font-family:${options.fontFamily ?? "'JetBrains Mono','DejaVu Sans Mono',monospace"};font-size:${size}px;line-height:1.2;white-space:pre}
.r{height:${Math.round(size * 1.2)}px}
.w{display:inline-block;width:2ch;overflow:hidden}
</style><div class="s">${rows.join("")}</div>`;
}

/** The bundle's browser (manifest bin.browser), or undefined outside a bundle. */
export function bundledBrowser(): string | undefined {
  return bundledBin("browser");
}

/** A bundled executable of the development shell's bundle (its manifest's `bin`). */
export function bundledBin(id: string): string | undefined {
  const manifest = process.env.HARNESS_MANIFEST;
  if (manifest === undefined || manifest === "") {
    return undefined;
  } else {
    return (JSON.parse(readFileSync(manifest, "utf8")) as { bin?: Record<string, string | undefined> }).bin?.[id];
  }
}

/**
 * The environment of a browser the tests start themselves: the bundle's fonts where the system has
 * no fontconfig (the build's sandbox), without which Chrome aborts, by the machine's browsers' rule.
 */
export function browserEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...browserFonts(process.env, bundledBin("browserFonts")) };
}

/**
 * Draws HTML into a PNG with the bundle's browser; one browser per call (captures are rare). Every
 * step of the browser is a wait of the watchdog's, none with a deadline of its own: a browser that
 * falls silent fails the capture, telling where.
 */
export async function screenshot(html: string): Promise<Buffer> {
  const executablePath = bundledBrowser();
  if (executablePath === undefined) {
    throw new NoBrowserError();
  } else {
    const { chromium } = await import("playwright-core");
    const launching = chromium.launch({ executablePath, args: ["--no-sandbox", "--font-render-hinting=none", "--force-color-profile=srgb"], env: browserEnv() });
    let browser: Awaited<typeof launching>;
    try {
      browser = await watched(launching, "a capture's browser started");
    } catch (error) {
      // the watchdog gave the launch up: the browser that comes after all is closed as it comes, never
      // left running (its children would hold the test process); its errors are nobody's, the capture
      // failed already with the watchdog's report
      void launching.then((late) => late.close()).catch(() => undefined);
      throw error;
    }
    try {
      const page = await watched(browser.newPage({ deviceScaleFactor: 1 }), "a capture's page");
      page.setDefaultTimeout(0);
      await watched(page.setContent(html), "a capture's HTML set");
      return await watched(page.locator(".s").screenshot(), "a capture shot");
    } finally {
      await watched(browser.close(), "a capture's browser closed");
    }
  }
}

/** No browser here to draw with: a capture has its text alone. */
export class NoBrowserError extends Error {
  constructor() {
    super("no browser: screenshots need the bundle's (HARNESS_MANIFEST)");
  }
}
