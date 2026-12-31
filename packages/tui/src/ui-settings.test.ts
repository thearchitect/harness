import assert from "node:assert/strict";
import { test } from "node:test";
import { indentText, librarySettings, tuiUiRows } from "./ui-settings.ts";

test("the theme the library draws by: the client's ui.theme, dark without it (never the terminal's system theme unasked)", () => {
  assert.equal(librarySettings({}).getTheme(), "dark");
  assert.equal(librarySettings({ "ui.theme": "" }).getTheme(), "dark");
  assert.equal(librarySettings({ "ui.theme": "light" }).getTheme(), "light");
  assert.equal(librarySettings({ "ui.theme": "system" }).getTheme(), "system");
});

test("the TUI's rows of the UI tab: what it draws by now, the library's defaults where unset; the code indent in spaces", async () => {
  const ui = {
    values: {} as Record<string, unknown>,
    async set(key: string, value: unknown) {
      if (value === undefined) {
        delete ui.values[key];
      } else {
        ui.values[key] = value;
      }
    },
  };
  const row = (id: string) => tuiUiRows(ui).find((candidate) => candidate.item.id === id);
  const shown = (): unknown[] =>
    tuiUiRows(ui).map((each) => [each.section, each.item.id, each.item.kind === "toggle" ? each.item.on : each.item.kind === "field" ? `${each.item.value}/${each.item.placeholder}` : undefined]);
  assert.deepEqual(shown(), [
    ["diagrams", "diagrams.images", true],
    ["images", "images", true],
    ["images", "images.width", "60/60"],
    ["ui-advanced", "code.indent", "2/2"],
    ["ui-advanced", "output.padding", true],
  ]);
  await row("images")?.apply();
  await row("images.width")?.apply("40");
  await row("code.indent")?.apply("0");
  await row("output.padding")?.apply();
  await row("diagrams.images")?.apply();
  assert.deepEqual(ui.values, { "ui.images.show": false, "ui.images.widthCells": 40, "ui.codeBlockIndent": "", "ui.outputPad": 0, "ui.mermaid.images": false });
  // no indent is drawn as none, not as the library's default
  assert.equal(librarySettings(ui.values).getCodeBlockIndent(), "");
  await assert.rejects(Promise.resolve(row("code.indent")?.apply("9")), /9: at most 8/);
  await row("code.indent")?.apply("");
  assert.equal(ui.values["ui.codeBlockIndent"], undefined);
  assert.deepEqual([indentText("    "), indentText("│ ")], ["4", '"│ "']);
});
