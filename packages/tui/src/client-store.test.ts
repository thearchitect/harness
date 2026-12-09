import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ClientSettings } from "#client/settings/client-settings.ts";
import { tuiClientStore } from "./client-store.ts";

test("two TUI windows of a machine: one's change of a setting reaches the other", async () => {
  const home = mkdtempSync(join(tmpdir(), "tui-store-"));
  const first = new ClientSettings(tuiClientStore(home));
  const second = new ClientSettings(tuiClientStore(home));
  await first.load();
  await second.load();
  const seen = new Promise<void>((resolve) => second.onChange(() => (second.get("ui.theme") === "light" ? resolve() : undefined)));
  await first.set("ui.theme", "light");
  // the watchers keep no process alive: the test's own timer does while it waits
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([seen, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("the other window never saw it")), 5000)))]);
  clearTimeout(timer);
  await second.set("ui.font.chat", { family: "terminus", size: 14 });
  assert.deepEqual(await tuiClientStore(home).read("settings"), { version: 2, "ui.theme": "light", "ui.font.chat": { family: "terminus", size: 14 } }, "in the document's current format");
});
