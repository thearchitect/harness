// /browser: the machine's browsers with their names as fields, `+ new`, the share switch when the
// session runs elsewhere; a rename applied when the selection leaves the row or on Enter, which opens
// the browser; a refused name said and kept; a removal asked twice; default keeps its name and stays;
// another window's change shows. A fake hub of browsers.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserList } from "#protocol/hub.ts";
import { browserNameProblem } from "#protocol/browsers.ts";
import { BrowsersDialog } from "./browsers-dialog.ts";

function hubOf(borrower?: string) {
  let list: BrowserList = { revision: 0, browsers: [{ id: "default", name: "default", open: false }] };
  const opened: string[] = [];
  const shared = new Set<string>();
  let tell: (list: BrowserList) => void = () => undefined;
  let closed = false;
  const next = (browsers: BrowserList["browsers"]): BrowserList => {
    list = { revision: list.revision + 1, browsers };
    return list;
  };
  const dialog = new BrowsersDialog({
    hub: "local",
    list: async () => list,
    create: async (name) => {
      const problem = browserNameProblem(name, list.browsers.map((browser) => browser.name));
      if (problem !== undefined) {
        throw new Error(problem);
      } else {
        return next([...list.browsers, { id: `b${list.revision}`, name, open: false }]);
      }
    },
    rename: async (id, name) => next(list.browsers.map((browser) => (browser.id === id ? { ...browser, name } : browser))),
    remove: async (id) => next(list.browsers.filter((browser) => browser.id !== id)),
    open: async (name) => {
      opened.push(name);
      return next(list.browsers.map((browser) => (browser.name === name ? { ...browser, open: true } : browser)));
    },
    onBrowsers: (listener) => {
      tell = listener;
      return () => (tell = () => undefined);
    },
    borrower: () => borrower,
    shared: (hub) => shared.has(hub),
    share: async (hub, on) => void (on ? shared.add(hub) : shared.delete(hub)),
    changed: () => undefined,
    close: () => (closed = true),
  });
  return { dialog, opened, shared, other: (browsers: BrowserList["browsers"]) => tell(next(browsers)), closed: () => closed, list: () => list };
}

const names = (dialog: BrowsersDialog): string[] => dialog.rows().map((row) => (row.kind === "browser" ? row.browser.name : row.kind === "new" ? "+ new" : `share ${row.hub}`));

test("+ new makes a browser of the name typed and opens it; default keeps its name; Enter opens", async () => {
  const { dialog, opened } = hubOf();
  await dialog.loaded;
  assert.deepEqual(names(dialog), ["default", "+ new"]);
  dialog.type("main");
  assert.equal(dialog.line()?.text, "default keeps its name");
  await dialog.enter();
  assert.deepEqual(opened, ["default"]);

  await dialog.move(1);
  dialog.type("work");
  await dialog.enter();
  assert.deepEqual(names(dialog), ["default", "work", "+ new"]);
  assert.deepEqual(opened, ["default", "work"]);
  assert.equal(dialog.selected, 1, "the new browser selected");
});

test("a rename is applied when the selection leaves the row; a refused name is said and stays", async () => {
  const { dialog, other } = hubOf();
  await dialog.loaded;
  other([
    { id: "default", name: "default", open: false },
    { id: "w", name: "work", open: false },
  ]);
  assert.deepEqual(names(dialog), ["default", "work", "+ new"], "another window's change shows");
  dialog.select(1);
  dialog.type("default");
  await dialog.move(1);
  assert.deepEqual(dialog.line(), { level: "warning", text: "default is taken" });
  assert.equal(dialog.selected, 1, "the row stays with what was typed");
  dialog.type("shop");
  await dialog.move(1);
  assert.deepEqual(names(dialog), ["default", "shop", "+ new"]);
  assert.equal(dialog.selected, 2);
  assert.equal(dialog.line()?.text, "work is shop now", "said on the next row");
});

test("Ctrl+D asks once, removes on the second; another key keeps it; default stays", async () => {
  const { dialog, other } = hubOf();
  await dialog.loaded;
  other([
    { id: "default", name: "default", open: false },
    { id: "w", name: "work", open: false },
  ]);
  await dialog.remove();
  assert.equal(dialog.line()?.text, "default stays");
  dialog.select(1);
  await dialog.remove();
  assert.match(dialog.line()?.text ?? "", /remove work.*Ctrl\+D again/);
  dialog.keep();
  await dialog.remove();
  assert.deepEqual(names(dialog), ["default", "work", "+ new"], "asked again after another key");
  await dialog.remove();
  assert.deepEqual(names(dialog), ["default", "+ new"]);
  assert.equal(dialog.line()?.text, "work: removed");
});

test("a session on another hub: the share switch; Esc closes", async () => {
  const { dialog, shared, closed } = hubOf("remote");
  await dialog.loaded;
  assert.deepEqual(names(dialog), ["default", "+ new", "share remote"]);
  dialog.select(2);
  await dialog.enter();
  assert.ok(shared.has("remote"));
  assert.deepEqual(dialog.rows()[2], { kind: "share", hub: "remote", on: true });
  dialog.close();
  assert.equal(closed(), true);
});
