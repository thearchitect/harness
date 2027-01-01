// The machine's browser's tabs as its extension tells them (docs/operations/browser.md): the
// operator's tab in front is the one of their last focused window; a model's tabs are in a group of
// their own, named after its session; a tab Memory Saver discarded loads again in its place, its
// history kept; a tab in front with a dialog open is refused at once. The extension's own API is
// reached from its window's page, opened in a model's tab.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { EXTENSION_ID, groupColor } from "#protocol/browser-extension.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";
import YAML from "yaml";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

test("the tab in front, the models' groups, a discarded tab loaded in its place, a dialog in front refused", async () => {
  const site = createServer((request, response) => {
    const name = request.url?.slice(1) ?? "";
    // the dialog opens as the page has loaded (a confirm in the page's script would hold its load)
    const dialog = name === "ask" ? "<script>addEventListener('load', () => queueMicrotask(() => confirm('sure?')))</script>" : "";
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(`<title>${name}</title>${dialog}`);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const at = (name: string): string => `http://127.0.0.1:${(site.address() as AddressInfo).port}/${name}`;
  const stand = await createStand({});
  closing.push(() => stand.down());
  const hub: HubConnection = await stand.connect();
  closing.push(() => hub.close());
  // a refusal is the call's answer too
  const call = async (args: Record<string, unknown>): Promise<string> =>
    JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "run", ...args } as never).catch((error: unknown) => ({ refused: String(error) })));
  const text = (answer: string): string => {
    const parsed = JSON.parse(answer) as { content?: { text?: string }[]; refused?: string };
    return parsed.content?.[0]?.text ?? parsed.refused ?? answer;
  };
  /** Runs in the extension's window's page (the model's second tab), in its main world (Patchright's own is isolated): its API at hand. */
  const extension = async (body: string): Promise<string> => {
    const answer = text(
      await call({
        script: `const pages = context.pages().filter((page) => page.url().startsWith("chrome-extension://"));
          const own = pages[0] ?? (await context.newPage());
          if (pages.length === 0) { await own.goto("chrome-extension://${EXTENSION_ID}/popup.html"); }
          return JSON.stringify(await own.evaluate(async () => { ${body} }, undefined, { isolatedContext: false }));`,
      }),
    );
    if (/^Error/.test(answer)) {
      throw new Error(`the extension's page: ${answer}`);
    } else {
      return answer;
    }
  };

  // the tab in front: the one the operator opened last
  await hub.request("browser_open", { url: at("one") });
  await until(async () => text(await call({ tab: "active", script: "return await page.title();" })) === "one", "the tab in front is told");
  await hub.request("browser_open", { url: at("two") });
  await until(async () => text(await call({ tab: "active", script: "return await page.title();" })) === "two", "the new tab in front is told");

  // the model's tabs: a group of their own, its color the caller's
  await call({ script: `await page.goto("${at("own")}"); return "";` });
  await until(async () => {
    const groups = JSON.parse(await extension("const tabs = await chrome.tabs.query({}); return Promise.all(tabs.filter((tab) => tab.groupId > 0).map(async (tab) => [tab.url, (await chrome.tabGroups.get(tab.groupId)).color]));")) as [string, string][];
    return groups.some(([url, color]) => url === at("own") && color === groupColor("test/a1"));
  }, "the model's tab in its group");
  const operator = JSON.parse(await extension("return (await chrome.tabs.query({})).filter((tab) => !tab.url.startsWith('chrome-extension')).map((tab) => [tab.url, tab.groupId]);")) as [string, number][];
  assert.ok(operator.filter(([url]) => url === at("one") || url === at("two")).every(([, group]) => group === -1), "the operator's tabs in no group");

  // the operator's tab discarded: loaded in its place, its history kept
  const tabs = text(JSON.stringify(await hub.request("browser_call", { caller: "test/a1", op: "tabs" })));
  const listed = (YAML.parse(tabs) as { tabs: { id: string; owner: string; title: string }[] }).tabs;
  const one = listed.find((tab) => tab.owner === "operator" && tab.title === "one")?.id;
  assert.ok(one !== undefined, tabs);
  await call({ tab: one, script: `await page.goto("${at("one-later")}"); return "";` });
  await extension(`const [tab] = await chrome.tabs.query({ url: "${at("one-later")}" }); await chrome.tabs.discard(tab.id); return "";`);
  await until(async () => (await extension("return (await chrome.tabs.query({ discarded: true })).length;")) === "1", "the tab is discarded");
  const woken = text(await call({ tab: one, script: "return `${await page.title()} ${await page.evaluate(() => history.length)}`;" }));
  assert.equal(woken, "one-later 2", "loaded in its place, its history kept");

  // a dialog in the tab in front: refused at once, with why
  await hub.request("browser_open", { url: at("ask") });
  await until(async () => /a dialog is open in it/.test(await call({ tab: "active", script: "return await page.title();" })), "the tab in front with its dialog is refused");
});
