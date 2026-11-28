// The TUI's interface settings (the client's own, client-settings.ts) as the library's components
// read them: an in-memory settings object of the agent library with the theme and the drawing
// options set from `ui.*`, its own defaults for the rest. Nothing of the agents' settings file.

import { SettingsManager } from "@earendil-works/pi-coding-agent";

/** The `ui.*` keys the TUI draws by, and where the library reads each. */
export function librarySettings(values: Record<string, unknown>): SettingsManager {
  const string = (key: string): string | undefined => (typeof values[key] === "string" && values[key] !== "" ? (values[key] as string) : undefined);
  const number = (key: string): number | undefined => (typeof values[key] === "number" && Number.isFinite(values[key]) ? (values[key] as number) : undefined);
  const boolean = (key: string): boolean | undefined => (typeof values[key] === "boolean" ? (values[key] as boolean) : undefined);
  const mermaid = string("ui.mermaid");
  const codeBlockIndent = string("ui.codeBlockIndent");
  const outputPad = number("ui.outputPad");
  return SettingsManager.inMemory({
    ...(string("ui.theme") !== undefined ? { theme: string("ui.theme") } : {}),
    ...(outputPad === 0 || outputPad === 1 ? { outputPad } : {}),
    markdown: {
      ...(codeBlockIndent !== undefined ? { codeBlockIndent } : {}),
      ...(mermaid === "off" || mermaid === "final" || mermaid === "streaming" ? { mermaid } : {}),
    },
    terminal: {
      ...(boolean("ui.images.show") !== undefined ? { showImages: boolean("ui.images.show") } : {}),
      ...(number("ui.images.widthCells") !== undefined ? { imageWidthCells: number("ui.images.widthCells") } : {}),
    },
  });
}
