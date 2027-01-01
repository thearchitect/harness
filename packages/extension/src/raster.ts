// harness's one rasterizer: an SVG as PNG through resvg in WebAssembly (no native module, no browser),
// its fonts from the bundle's manifest — the diagrams' Liberation Sans (the metrics of Arial, which
// mermaid measures with), and the terminal's DejaVu Sans Mono (a screen's cells, terminal/src/svg.ts:
// a task's screen as an image, the tests' captures). Synchronous once initialized; for the CLI, the
// agent, the TUI's diagram worker and the tests, never a window's main thread.

import { readFileSync } from "node:fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { TERMINAL_FONT } from "#terminal/svg.ts";
import { readManifest } from "./manifest.ts";

/** The fonts a picture is drawn with, by what it is. */
export type RasterFonts = "diagram" | "terminal";

const FAMILIES: Record<RasterFonts, string> = { diagram: "Liberation Sans", terminal: TERMINAL_FONT };

let fonts: Record<RasterFonts, Uint8Array[]> | undefined;
let initializing: Promise<void> | undefined;

/** Loads resvg's WebAssembly and the fonts the manifest names. */
export function initRaster(): Promise<void> {
  initializing ??= (async () => {
    const bundle = readManifest();
    if ("problem" in bundle) {
      throw new Error(`pictures: ${bundle.problem}`);
    } else if (bundle.manifest.files === undefined) {
      throw new Error("pictures: the harness manifest names no files (an older bundle)");
    } else {
      const files = bundle.manifest.files;
      await initWasm(readFileSync(files.resvgWasm));
      fonts = { diagram: files.diagramFonts.map((path) => readFileSync(path)), terminal: files.terminalFonts.map((path) => readFileSync(path)) };
    }
  })();
  return initializing;
}

/** An SVG as PNG, `scale` times its size, on `background` (a CSS colour) or transparent, in the fonts of its kind (a diagram's by default). */
export function png(svg: string, options: { scale: number; background?: string; fonts?: RasterFonts }): Uint8Array {
  if (fonts === undefined) {
    throw new Error("resvg is not initialized: await initRaster() first");
  } else {
    const kind = options.fonts ?? "diagram";
    const family = FAMILIES[kind];
    const resvg = new Resvg(svg, {
      fitTo: { mode: "zoom", value: options.scale },
      ...(options.background !== undefined ? { background: options.background } : {}),
      font: { fontBuffers: fonts[kind], loadSystemFonts: false, defaultFontFamily: family, sansSerifFamily: family, monospaceFamily: family },
    });
    try {
      const image = resvg.render();
      try {
        return image.asPng();
      } finally {
        image.free();
      }
    } finally {
      resvg.free();
    }
  }
}
