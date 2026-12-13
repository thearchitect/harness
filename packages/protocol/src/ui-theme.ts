// The theme a client draws by: `ui.theme` of its own settings, and without it dark — in every
// client (the TUI, the app), in the hub that resolves the app's colors and in the agents that draw
// bridged components. pi's `system` (from the terminal's colors) is a theme to choose, never the
// default.

/** The theme of a client whose settings name none. */
export const DEFAULT_UI_THEME = "dark";

/** The theme a client's settings choose: `ui.theme`, or the default. */
export function uiTheme(settings: Record<string, unknown>): string {
  const name = settings["ui.theme"];
  return typeof name === "string" && name !== "" ? name : DEFAULT_UI_THEME;
}
