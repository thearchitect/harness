// The machine's browser as it starts, with a Chrome of the test's own: nothing is asked of it before
// its own first window is there (a tab made before it would be a window more), and one that ends, or
// is let go of, meanwhile is told as such.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import type { BrowserRunning } from "#protocol/browsers.ts";
import YAML from "yaml";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import type { Runtime } from "./browser.ts";
import type { Chrome, Message } from "./chrome.ts";
import { SharedBrowser } from "./shared.ts";

const home = mkdtempSync(join(tmpdir(), "hs-shared-"));
after(() => rmSync(home, { recursive: true, force: true }));

/** A Chrome that notes what it is asked, and shows its first window when told. */
function starting() {
  const asked: string[] = [];
  const events: ((event: Message) => void)[] = [];
  const exits: ((exit: { code: null; signal: null; held: true; released?: true }) => void)[] = [];
  const running: (BrowserRunning | undefined)[] = [];
  const tab = { targetId: "T1", type: "page", url: "chrome://newtab/", title: "New Tab" };
  const chrome = {
    alive: true,
    send: async (method: string) => {
      asked.push(method);
      return method === "Target.getTargets" ? { targetInfos: [tab] } : {};
    },
    sendRoot: async (method: string) => {
      asked.push(method);
      return {};
    },
    onEvent: (listener: (event: Message) => void) => events.push(listener),
    onExit: (listener: (exit: { code: null; signal: null; held: true; released?: true }) => void) => exits.push(listener),
    end: (released = false) => {
      chrome.alive = false;
      exits.forEach((listener) => listener({ code: null, signal: null, held: true, ...(released ? { released: true as const } : {}) }));
    },
    release: async () => {
      asked.push("release");
      chrome.end(true);
    },
  };
  const runtime = { home, sessionProxy: () => undefined, browserProxy: () => ({}), log: () => undefined } as unknown as Runtime;
  const browser = new SharedBrowser("the profile", runtime, (now) => running.push(now), async () => ({ chrome: chrome as unknown as Chrome, fresh: true }));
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
  const listed = ((await watched(tabs, "the call")) as { text?: string }[]).map((block) => block.text ?? "").join("\n");
  const [tab] = (YAML.parse(listed) as { tabs: { id: string; owner: string; title: string }[] }).tabs;
  assert.deepEqual([tab?.id, tab?.owner, tab?.title], ["t1", "operator", "New Tab"]);
  assert.deepEqual(running, [{}], "running, its proxy not connected to (no holder here)");
});

test("ended before its first window: the call says so, and the browser is not told as running", async () => {
  const { asked, browser, chrome, running } = starting();
  const tabs = browser.tabs("test/a1");
  await until(() => asked.includes("Target.setDiscoverTargets"), "the browser is asked for its tabs");
  chrome.end();
  await assert.rejects(watched(tabs, "the call"), /ended as it started/);
  assert.equal(running.at(-1), undefined);
});

test("the host's end before its first window: the browser is let go of, never closed", async () => {
  const { asked, browser } = starting();
  const tabs = browser.tabs("test/a1");
  await until(() => asked.includes("Target.setDiscoverTargets"), "the browser is asked for its tabs");
  await Promise.all([watched(browser.close(), "the end"), assert.rejects(tabs, /ended as it started/)]);
  assert.ok(asked.includes("release"));
  assert.ok(!asked.includes("Browser.close"));
});
