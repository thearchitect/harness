// What pi's interactive mode gives its components that pi's package does not export: the
// process-wide theme instance, the theme controller (the terminal's colors and appearance, the
// system theme), the Mermaid transformer and the app keybindings (`app.*`, whose keys the components'
// hints show). Imported by their files' paths (pi's package exports none of them): static imports,
// so one graph of modules — the same instances pi's own modules use, in the sources and in a
// bundle alike. An update of pi that moves one of them fails here at once: the import does not
// resolve (pi-internals.test.ts loads this module).

import type { CustomEntry, EntryRenderer, KeybindingsManager, MarkdownTransformer, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { KeybindingsConfig, TUI } from "@earendil-works/pi-tui";
import { theme } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { InteractiveThemeController } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme-controller.js";
import { createMermaidMarkdownTransformer } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/mermaid.js";
import { KeybindingsManager as PiKeybindingsManager } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { CustomEntryComponent } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js";
import { copyToClipboard as piCopyToClipboard, readClipboardFilePaths, readClipboardText } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js";
import { extensionForImageMimeType, readClipboardImage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard-image.js";
import { openBrowser as piOpenBrowser } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/open-browser.js";
import { cropKittyImageLine, getKittyImageMetadata, getMaxKittyImageRows, isImageLine } from "../../../node_modules/@earendil-works/pi-tui/dist/terminal-image.js";
import type { Clipboard } from "./clipboard.ts";

/** The theme pi's components draw with now. */
export function getTheme(): Theme {
  return theme;
}

export type ThemeController = {
  applyFromSettings(): void;
  setThemeSetting(themeSetting: string): void;
  getThemeSelection(): string | undefined;
  dispose(): void;
};

/**
 * The theme as pi applies it: the setting (or the system theme, from the terminal's colors), kept in
 * step with the terminal's light/dark switches. `onChanged` runs when the theme changed.
 */
export function themeController(
  ui: TUI,
  options: { settings: () => SettingsManager; theme: string | undefined; onError: (message: string) => void; onChanged: () => void },
): ThemeController {
  return new InteractiveThemeController(ui, {
    getSettingsManager: options.settings,
    showError: options.onError,
    onChanged: options.onChanged,
    ...(options.theme !== undefined ? { initialThemeSetting: options.theme } : {}),
  });
}

/** Mermaid code blocks drawn as diagrams, as pi draws them. */
export function mermaidTransformer(settings: () => SettingsManager): MarkdownTransformer {
  return createMermaidMarkdownTransformer({ getMode: () => settings().getMermaidRenderingMode(), theme: getTheme() });
}

export type { CustomEntryComponent };

/** An extension's entry as pi draws it: a blank line above, the renderer's content, its key hints. */
export function customEntryComponent(entry: CustomEntry<unknown>, renderer: EntryRenderer, outputPad: number): CustomEntryComponent {
  return new CustomEntryComponent(entry, renderer, outputPad);
}

/** Copies text to the system clipboard as pi does (OSC 52 where the terminal takes it, the native tools otherwise). */
export function copyToClipboard(text: string): Promise<void> {
  return piCopyToClipboard(text);
}

/** The system clipboard as pi reads it (native files, images through wl-paste/xclip/the native module, text). */
export const systemClipboard: Clipboard = {
  filePaths: () => readClipboardFilePaths(),
  image: () => readClipboardImage(),
  text: () => readClipboardText(),
  extensionOf: (mimeType) => extensionForImageMimeType(mimeType) ?? undefined,
};

/** Opens a link in this machine's browser, as pi does (no shell). */
export function openBrowser(url: string): void {
  piOpenBrowser(url);
}

/**
 * A Kitty image line's placement cut to the rows in sight (`hidden` rows above them), as pi-tui's
 * layout cuts it for a scroll view that spans the screen; undefined when the line places no image
 * that reaches past `hidden` rows. The images' registry is pi-tui's own (one module instance).
 */
export function croppedImageLine(line: string, hidden: number, visible: number): string | undefined {
  const metadata = isImageLine(line) ? getKittyImageMetadata(line) : undefined;
  return metadata !== undefined && hidden < metadata.rows ? cropKittyImageLine(line, hidden, Math.min(visible, metadata.rows - hidden)) : undefined;
}

/** How many rows the tallest image placed so far spans (how far above the view an image's line can be). */
export function tallestImageRows(): number {
  return getMaxKittyImageRows();
}

/** pi's keybindings (`tui.*` and `app.*`) with `bindings` over their defaults. */
export function piKeybindings(bindings: KeybindingsConfig): KeybindingsManager {
  return new PiKeybindingsManager(bindings);
}
