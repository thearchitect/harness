// A diagram's SVG as PNG: resvg in WebAssembly (no native module), its fonts Liberation Sans — the
// metrics of Arial, which mermaid measures with — both from the bundle's manifest. Synchronous once
// initialized; for the CLI and the TUI's diagram worker, never a window's main thread. Node's side of
// the diagrams (it reads files): the engine it rasterizes for (client/diagrams/mermaid.ts) is every
// client's.

import { readFileSync } from "node:fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { readManifest } from "#extension/manifest.ts";

const FONT = "Liberation Sans";

let fonts: Uint8Array[] | undefined;
let initializing: Promise<void> | undefined;

/** Loads resvg's WebAssembly and the fonts the manifest names. */
export function initRaster(): Promise<void> {
  initializing ??= (async () => {
    const bundle = readManifest();
    if ("problem" in bundle) {
      throw new Error(`diagrams as images: ${bundle.problem}`);
    } else if (bundle.manifest.files === undefined) {
      throw new Error("diagrams as images: the harness manifest names no files (an older bundle)");
    } else {
      const files = bundle.manifest.files;
      await initWasm(readFileSync(files.resvgWasm));
      fonts = files.diagramFonts.map((path) => readFileSync(path));
    }
  })();
  return initializing;
}

/** An SVG as PNG, `scale` times its size, on `background` (a CSS colour) or transparent. */
export function png(svg: string, options: { scale: number; background?: string }): Uint8Array {
  if (fonts === undefined) {
    throw new Error("resvg is not initialized: await initRaster() first");
  } else {
    const resvg = new Resvg(svg, {
      fitTo: { mode: "zoom", value: options.scale },
      ...(options.background !== undefined ? { background: options.background } : {}),
      font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: FONT, sansSerifFamily: FONT },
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
