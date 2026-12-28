// A table installed is the process's keybindings over pi's definitions; pi's KeybindingsManager,
// imported by its file's path, loads (an update of pi that moves it fails here).

import assert from "node:assert/strict";
import { test } from "node:test";
import { getKeybindings } from "@earendil-works/pi-tui";
import { installKeybindings } from "./keybindings.ts";

test("installed, the table's keys are the process's; pi's actions it leaves out keep pi's", () => {
  installKeybindings({ "app.message.copy": ["ctrl+x"], "app.tools.expand": ["ctrl+e", "alt+e"] });
  assert.deepEqual(getKeybindings().getKeys("app.message.copy" as never), ["ctrl+x"]);
  assert.deepEqual(getKeybindings().getKeys("app.tools.expand" as never), ["ctrl+e", "alt+e"]);
  assert.ok(getKeybindings().getKeys("tui.select.cancel" as never).length > 0, "pi-tui's own definition");
});
