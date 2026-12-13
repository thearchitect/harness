// Themes for clients that draw them themselves (the app): pi resolves a theme — its own dark and
// light, or the user's `~/.harness/agent/themes/*.json` (AGENT_DIR_ENV) — to hex colors. pi's theme
// module is not among its package exports: it is imported by its file's path, when first asked for
// (a literal import: the module pi's own modules use, in the sources and in a bundle alike).

import type { ThemeColors } from "#protocol/hub.ts";
import { AGENT_DIR_ENV, layoutOf } from "#protocol/layout.ts";
import { DEFAULT_UI_THEME } from "#protocol/ui-theme.ts";

type ThemeModule = {
  getResolvedThemeColors(name: string): Record<string, string>;
  getThemeExportColors(name: string): { pageBg?: string; cardBg?: string; infoBg?: string };
  getAvailableThemes(): string[];
  isLightTheme(name: string): boolean;
};

let module: Promise<ThemeModule> | undefined;

function themes(): Promise<ThemeModule> {
  module ??= import("../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
  return module;
}

/** The colors of `name` (the clients' default when unknown); the user's themes are found under pi's `agent/themes`. */
export async function themeColors(dataDir: string, name: string | undefined): Promise<ThemeColors> {
  // the library's theme loader takes the directory from the environment alone; a process may serve
  // several homes (tests), so it is set for this call
  const previous = process.env[AGENT_DIR_ENV];
  process.env[AGENT_DIR_ENV] = layoutOf(dataDir).agent;
  try {
    const theme = await themes();
    const names = theme.getAvailableThemes();
    const chosen = name !== undefined && names.includes(name) ? name : DEFAULT_UI_THEME;
    const colors = theme.getResolvedThemeColors(chosen);
    const page = theme.getThemeExportColors(chosen);
    const light = theme.isLightTheme(chosen);
    return {
      name: chosen,
      appearance: light ? "light" : "dark",
      // a theme without page colors: pi's export defaults
      colors: { ...colors, pageBg: page.pageBg ?? (light ? "#f8f8f8" : "#18181e"), cardBg: page.cardBg ?? (light ? "#ffffff" : "#1e1e24"), infoBg: page.infoBg ?? colors.searchMatchBg ?? "#3c3c1e" },
      names,
    };
  } finally {
    if (previous === undefined) {
      delete process.env[AGENT_DIR_ENV];
    } else {
      process.env[AGENT_DIR_ENV] = previous;
    }
  }
}
