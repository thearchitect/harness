import assert from "node:assert/strict";
import { test } from "node:test";
import { librarySettings } from "./ui-settings.ts";

test("the theme the library draws by: the client's ui.theme, dark without it (never the terminal's system theme unasked)", () => {
  assert.equal(librarySettings({}).getTheme(), "dark");
  assert.equal(librarySettings({ "ui.theme": "" }).getTheme(), "dark");
  assert.equal(librarySettings({ "ui.theme": "light" }).getTheme(), "light");
  assert.equal(librarySettings({ "ui.theme": "system" }).getTheme(), "system");
});
