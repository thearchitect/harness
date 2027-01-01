// Screen captures of a terminal: the cell grid becomes an SVG picture (terminal/src/svg.ts) that the
// product's rasterizer draws into a PNG (extension/src/raster.ts: resvg and the bundle's monospace
// font, as a task's screen is drawn for the model). The text and the ANSI go next to it (screen.txt,
// screen.ansi): captures are for people reviewing a run; test verdicts never depend on pixels. The
// bundle's browser, which the tests start themselves, is found here too.

import { readFileSync } from "node:fs";
import { browserFonts } from "#extension/browser/host.ts";
import { initRaster, png } from "#extension/raster.ts";
import type { Cell } from "#terminal/screen.ts";
import { screenSvg, type TerminalColors } from "#terminal/svg.ts";

/** The grid as a PNG on the terminal's own colours (a dark terminal's unless given); without the bundle's manifest, a NoRasterError. */
export async function screenPng(grid: Cell[][], colors?: TerminalColors): Promise<Buffer> {
  if (process.env.HARNESS_MANIFEST === undefined || process.env.HARNESS_MANIFEST === "") {
    throw new NoRasterError();
  } else {
    await initRaster();
    return Buffer.from(png(screenSvg(grid, colors !== undefined ? { colors } : {}), { scale: 1, fonts: "terminal" }));
  }
}

/** No manifest here to draw with (its fonts, resvg's WebAssembly): a capture has its text alone. */
export class NoRasterError extends Error {
  constructor() {
    super("no pictures: screenshots need the bundle's manifest (HARNESS_MANIFEST)");
  }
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
