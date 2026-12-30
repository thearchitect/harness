// What pi's interactive mode gives its components that pi's package does not export: the
// process-wide theme instance, the theme controller (the terminal's colors and appearance, the
// system theme) and its colours as hex, the clipboard and the browser's opener (the library's
// keybindings: client/input/library-keys.ts, installed by extension/presentation/tui/keybindings.ts). Imported by their files' paths (pi's package exports none of them): static imports,
// so one graph of modules — the same instances pi's own modules use, in the sources and in a
// bundle alike. An update of pi that moves one of them fails here at once: the import does not
// resolve (pi-internals.test.ts loads this module).

import type { CustomEntry, EntryRenderer, SettingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { getResolvedThemeColors, getThemeExportColors, isLightTheme, theme } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { InteractiveThemeController } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme-controller.js";
import { CustomEntryComponent } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js";
import { copyToClipboard as piCopyToClipboard, readClipboardFilePaths, readClipboardText } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard.js";
import { extensionForImageMimeType, readClipboardImage } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/clipboard-image.js";
import { openBrowser as piOpenBrowser } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/open-browser.js";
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
  options: { settings: () => SettingsManager; theme: string; onError: (message: string) => void; onChanged: () => void },
): ThemeController {
  return new InteractiveThemeController(ui, {
    getSettingsManager: options.settings,
    showError: options.onError,
    onChanged: options.onChanged,
    initialThemeSetting: options.theme,
  });
}

/**
 * A theme's colours as hex, by its name: its tokens, and the page's and the card's backgrounds (a
 * theme without them: pi's export defaults, as the hub gives them to the app, hub/src/themes.ts).
 */
export function themeHexColors(name: string | undefined): Record<string, string> {
  const colors = getResolvedThemeColors(name);
  const page = getThemeExportColors(name);
  const light = isLightTheme(name);
  return { ...colors, pageBg: page.pageBg ?? (light ? "#f8f8f8" : "#18181e"), cardBg: page.cardBg ?? (light ? "#ffffff" : "#1e1e24") };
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
