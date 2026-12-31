// The TUI's interface settings (the client's own, client-settings.ts) as the library's components
// read them: an in-memory settings object of the agent library with the theme and the drawing
// options set from `ui.*`, its own defaults for the rest. Nothing of the agents' settings file.

import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { uiTheme } from "#protocol/ui-theme.ts";
import { toggleRow, wholeNumber, type UiRow, type UiSettings } from "#client/workbench/ui-section.ts";

/** The widest code block indent the panel sets, in spaces. */
const MAX_INDENT = 8;

/** The `ui.*` keys the TUI draws by, and where the library reads each. */
export function librarySettings(values: Record<string, unknown>): SettingsManager {
  const number = (key: string): number | undefined => (typeof values[key] === "number" && Number.isFinite(values[key]) ? (values[key] as number) : undefined);
  const boolean = (key: string): boolean | undefined => (typeof values[key] === "boolean" ? (values[key] as boolean) : undefined);
  // no indent at all is an indent too
  const codeBlockIndent = typeof values["ui.codeBlockIndent"] === "string" ? values["ui.codeBlockIndent"] : undefined;
  const outputPad = number("ui.outputPad");
  return SettingsManager.inMemory({
    theme: uiTheme(values),
    ...(outputPad === 0 || outputPad === 1 ? { outputPad } : {}),
    markdown: {
      ...(codeBlockIndent !== undefined ? { codeBlockIndent } : {}),
    },
    terminal: {
      ...(boolean("ui.images.show") !== undefined ? { showImages: boolean("ui.images.show") } : {}),
      ...(number("ui.images.widthCells") !== undefined ? { imageWidthCells: number("ui.images.widthCells") } : {}),
    },
  });
}

/** An indent as the panel shows it: its spaces counted, any other text quoted. */
export function indentText(indent: string): string {
  return /^ *$/.test(indent) ? String(indent.length) : JSON.stringify(indent);
}

/**
 * The TUI's own rows of the panel's UI tab: the diagrams as images, the images in a terminal, the
 * transcript's code indent and output padding — each shown by what the TUI draws by now, the
 * library's default where unset.
 */
export function tuiUiRows(ui: UiSettings): UiRow[] {
  const now = librarySettings(ui.values);
  const initial = librarySettings({});
  const width = now.getImageWidthCells();
  const pad = now.getOutputPad();
  return [
    toggleRow(ui, "diagrams", "diagrams.images", "as images", "ui.mermaid.images"),
    { section: "images", item: { kind: "toggle", id: "images", label: "images", tone: "success", on: now.getShowImages() }, apply: () => ui.set("ui.images.show", !now.getShowImages()) },
    {
      section: "images",
      item: { kind: "field", id: "images.width", label: "image width", value: String(width), placeholder: String(initial.getImageWidthCells()) },
      apply: async (typed = "") => ui.set("ui.images.widthCells", typed.trim() === "" ? undefined : wholeNumber(typed, 1)),
    },
    {
      section: "ui-advanced",
      item: { kind: "field", id: "code.indent", label: "code indent", value: indentText(now.getCodeBlockIndent()), placeholder: indentText(initial.getCodeBlockIndent()) },
      apply: async (typed = "") => ui.set("ui.codeBlockIndent", typed.trim() === "" ? undefined : " ".repeat(wholeNumber(typed, 0, MAX_INDENT))),
    },
    { section: "ui-advanced", item: { kind: "toggle", id: "output.padding", label: "output padding", tone: "success", on: pad === 1 }, apply: () => ui.set("ui.outputPad", pad === 1 ? 0 : 1) },
  ];
}
