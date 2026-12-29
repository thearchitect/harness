import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CLIENT_SETTINGS } from "#protocol/documents/kinds.ts";
import { ClientSettings, memoryClientStore, type ClientStore } from "./client-settings.ts";
import { viewStoreOf } from "./stores.ts";

describe("a client's settings", () => {
  test("loaded from its store; a key set and removed on the file as it is", async () => {
    const store = memoryClientStore({ settings: { "ui.theme": "light" } });
    const settings = new ClientSettings(store);
    await settings.load();
    assert.equal(settings.get("ui.theme"), "light");
    await store.update("settings", (current) => ({ ...(current as object), "ui.font.chat": { family: "terminus", size: 14 } }));
    await settings.set("ui.theme", "dark");
    assert.deepEqual(await store.read("settings"), { version: CLIENT_SETTINGS.version, "ui.theme": "dark", "ui.font.chat": { family: "terminus", size: 14 } }, "another writer's key kept, in the current format");
    await settings.set("ui.theme", undefined);
    assert.deepEqual(settings.values, { "ui.font.chat": { family: "terminus", size: 14 } });
  });

  test("another window's write reaches it once; its own write does not come back as a change", async () => {
    let deliver: ((value: unknown) => void) | undefined;
    const inner = memoryClientStore();
    const store: ClientStore = { ...inner, watch: (_file, listener) => ((deliver = listener), () => undefined) };
    const settings = new ClientSettings(store);
    let changes = 0;
    settings.onChange(() => (changes += 1));
    await settings.set("ui.theme", "dark");
    assert.equal(changes, 1);
    deliver?.({ "ui.theme": "dark" });
    assert.equal(changes, 1, "its own write");
    deliver?.({ "ui.theme": "light" });
    assert.equal(changes, 2);
    assert.equal(settings.get("ui.theme"), "light");
  });

  test("a window's view in the store, merged by tab with another window's", async () => {
    const store = memoryClientStore();
    const views = viewStoreOf(store);
    await views.save({ tabs: { "local/a": { scroll: "follow", expanded: false, selected: "session" } }, active: { hub: "local", sessionId: "a" } });
    await views.save({ tabs: { "local/b": { scroll: "follow", expanded: true, selected: "session" } }, active: { hub: "local", sessionId: "b" } });
    const loaded = await views.load();
    assert.deepEqual(Object.keys(loaded?.tabs ?? {}).sort(), ["local/a", "local/b"]);
  });
});
