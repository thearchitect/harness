import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ClientSettings } from "#client/settings/client-settings.ts";
import { CLIENT_SETTINGS } from "#protocol/documents/kinds.ts";
import { watched } from "#testkit/watchdog.ts";
import { tuiClientStore } from "./client-store.ts";

test("two TUI windows of a machine: one's change of a setting reaches the other", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-store-"));
  const first = new ClientSettings(tuiClientStore(home));
  const second = new ClientSettings(tuiClientStore(home));
  await first.load();
  await second.load();
  const seen = new Promise<void>((resolve) => second.onChange(() => (second.get("ui.theme") === "light" ? resolve() : undefined)));
  await first.set("ui.theme", "light");
  // the watchers keep no process alive: the open wait does (watchdog.ts)
  await watched(seen, "the other window sees the change");
  await second.set("ui.font.chat", { family: "terminus", size: 14 });
  assert.deepEqual(await tuiClientStore(home).read("settings"), { version: CLIENT_SETTINGS.version, "ui.theme": "light", "ui.font.chat": { family: "terminus", size: 14 } }, "in the document's current format");
});
