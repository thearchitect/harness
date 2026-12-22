// The machine's browser as it starts, with a Chrome of the test's own: nothing is asked of it before
// its own first window is there (a tab made before it would be a window more), and one that ends, or
// is closed, meanwhile is told as such.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import type { BrowserRunning } from "#protocol/browsers.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import type { Runtime } from "./browser.ts";
import type { Chrome, Message } from "./chrome.ts";
import { SharedBrowser } from "./shared.ts";

/** A Chrome that notes what it is asked, and shows its first window when told. */
function starting() {
  const asked: string[] = [];
  const events: ((event: Message) => void)[] = [];
  const exits: (() => void)[] = [];
  const running: (BrowserRunning | undefined)[] = [];
  const tab = { targetId: "T1", type: "page", url: "chrome://newtab/", title: "New Tab" };
  const chrome = {
    alive: true,
    send: async (method: string) => {
      asked.push(method);
      return method === "Target.getTargets" ? { targetInfos: [tab] } : {};
    },
    onEvent: (listener: (event: Message) => void) => events.push(listener),
    onExit: (listener: () => void) => exits.push(listener),
    end: () => {
      chrome.alive = false;
      exits.forEach((listener) => listener());
    },
    close: async () => {
      asked.push("close");
      chrome.end();
    },
  };
  const runtime = { proxy: () => undefined, log: () => undefined } as unknown as Runtime;
  const browser = new SharedBrowser("the profile", runtime, (now) => running.push(now), async () => chrome as unknown as Chrome);
  return { asked, browser, chrome, running, show: () => events.forEach((listener) => listener({ method: "Target.targetCreated", params: { targetInfo: tab } } as Message)) };
}

test("open once Chrome's own first window is there: nothing is asked of it before", async () => {
  const { asked, browser, running, show } = starting();
  const tabs = browser.tabs("test/a1");
  await until(() => asked.includes("Target.setDiscoverTargets"), "the browser is asked for its tabs");
  // whatever would follow the answer at once has followed it
  await turn();
  assert.deepEqual([asked, running], [["Target.setDiscoverTargets"], []]);
  show();
  assert.match(JSON.stringify(await watched(tabs, "the call")), /t1 {2}operator {2}New Tab/);
  assert.deepEqual(running, [{ proxied: false }]);
});

test("ended before its first window: the call says so, and the browser is not told as running", async () => {
  const { asked, browser, chrome, running } = starting();
  const tabs = browser.tabs("test/a1");
  await until(() => asked.includes("Target.setDiscoverTargets"), "the browser is asked for its tabs");
  chrome.end();
  await assert.rejects(watched(tabs, "the call"), /ended as it started/);
  assert.equal(running.at(-1), undefined);
});

test("closed before its first window: Chrome is closed, not left behind", async () => {
  const { asked, browser } = starting();
  const tabs = browser.tabs("test/a1");
  await until(() => asked.includes("Target.setDiscoverTargets"), "the browser is asked for its tabs");
  await Promise.all([watched(browser.close(), "the close"), assert.rejects(tabs, /ended as it started/)]);
  assert.ok(asked.includes("close"));
});
