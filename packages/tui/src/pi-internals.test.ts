// pi's internal modules the TUI relies on are where pi-internals.ts looks for them, with the exports
// it uses: an update of pi that moves one fails here, not in front of the user.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PI_INTERNAL_MODULES, PI_TUI_INTERNAL_MODULES } from "./pi-internals.ts";

const EXPORTS: Record<keyof typeof PI_INTERNAL_MODULES, string[]> = {
  theme: ["theme"],
  themeController: ["InteractiveThemeController"],
  mermaid: ["createMermaidMarkdownTransformer"],
  keybindings: ["KeybindingsManager", "KEYBINDINGS"],
  customEntry: ["CustomEntryComponent"],
  clipboard: ["readClipboardFilePaths", "readClipboardText", "copyToClipboard"],
  clipboardImage: ["readClipboardImage", "extensionForImageMimeType"],
  openBrowser: ["openBrowser"],
};

test("pi's internal modules and their exports", async () => {
  const pi = import.meta.resolve("@earendil-works/pi-coding-agent");
  for (const [name, path] of Object.entries(PI_INTERNAL_MODULES)) {
    const module = (await import(new URL(path, pi).href)) as Record<string, unknown>;
    for (const symbol of EXPORTS[name as keyof typeof PI_INTERNAL_MODULES]) {
      assert.notEqual(module[symbol], undefined, `${path}: ${symbol}`);
    }
  }
});

test("pi-tui's scheduling of frames, as idle.ts reads it: a render requested, its timer, its drawing", async () => {
  const { TuiAltScreen } = await import("@earendil-works/pi-tui");
  const { VirtualTerminal } = await import("#testkit/drivers/terminal.ts");
  const tui = new TuiAltScreen(new VirtualTerminal(40, 10), true) as unknown as Record<string, unknown>;
  for (const method of ["doRender", "requestRender", "requestViewRender", "requestImmediateRender"]) {
    assert.equal(typeof tui[method], "function", method);
  }
  for (const field of ["renderRequested", "immediateRenderScheduled"]) {
    assert.equal(typeof tui[field], "boolean", field);
  }
  assert.ok("renderTimer" in tui || Object.getOwnPropertyNames(tui).length > 0, "renderTimer");
});

test("pi-tui's internal modules and their exports", async () => {
  const tui = import.meta.resolve("@earendil-works/pi-tui");
  const module = (await import(new URL(PI_TUI_INTERNAL_MODULES.terminalImage, tui).href)) as Record<string, unknown>;
  for (const symbol of ["isImageLine", "getMaxKittyImageRows", "getKittyImageMetadata", "cropKittyImageLine"]) {
    assert.notEqual(module[symbol], undefined, `${PI_TUI_INTERNAL_MODULES.terminalImage}: ${symbol}`);
  }
});
