// What the operator sends from the machine's browser to a session (docs/operations/browser.md): each
// item of harness's menu goes to the window they work in (the last that said so: client_active) and
// to no other; with no window, nothing is sent and the extension's window says so; a picture is a
// file the hub keeps for the window to take; a whole page taller than a picture holds is cut, and
// said so. Chrome's own menu takes no click but the operator's: an item is chosen through the
// extension, as a click on it would choose it.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { Logger, type LogRecord } from "#protocol/log.ts";
import { EXTENSION_ID } from "#protocol/browser-extension.ts";
import type { BrowserItem, HubEvent } from "#protocol/hub.ts";
import { readLogs } from "#hub/log-files.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

const PAGE = `<title>words</title><p id="words">hello world</p><a id="link" href="https://example.test/linked">a link</a>
<script>getSelection().selectAllChildren(document.getElementById("words"));</script>`;
const TALL = `<title>tall</title><div style="height: 20000px; background: linear-gradient(red, blue)"></div>`;

test("each item of the menu to the window the operator works in, to no other; no window: nothing sent, and said so", async () => {
  const site = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(request.url === "/tall" ? TALL : PAGE);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const at = (path: string): string => `http://127.0.0.1:${(site.address() as AddressInfo).port}${path}`;
  const stand = await createStand({});
  closing.push(() => stand.down());
  const first: HubConnection = await stand.connect();
  closing.push(() => first.close());
  const second: HubConnection = await stand.connect();
  closing.push(() => second.close());
  const sentTo = (connection: HubConnection): BrowserItem[][] => {
    const received: BrowserItem[][] = [];
    connection.onEvent((event: HubEvent) => (event.ev === "browser_sent" ? received.push(event.items) : undefined));
    return received;
  };
  const firstGot = sentTo(first);
  const secondGot = sentTo(second);

  // the extension's window, in a model's tab: an item chosen there as a click would choose it
  const run = async (script: string): Promise<string> => {
    const answer = (await first.request("browser_call", { caller: "test/a1", op: "run", script })) as { content: { text?: string }[] };
    return answer.content[0]?.text ?? "";
  };
  const extension = async (body: string): Promise<string> => {
    const answer = await run(`const pages = context.pages().filter((page) => page.url().startsWith("chrome-extension://"));
      const own = pages[0] ?? (await context.newPage());
      if (pages.length === 0) { await own.goto("chrome-extension://${EXTENSION_ID}/popup.html"); }
      return JSON.stringify(await own.evaluate(async () => { ${body} }, undefined, { isolatedContext: false }));`);
    if (/^Error/.test(answer)) {
      throw new Error(`the extension's page: ${answer}`);
    } else {
      return answer;
    }
  };
  const choose = (item: string, url: string, extra: Record<string, unknown> = {}): Promise<string> =>
    extension(`const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(url)} });
      return chrome.runtime.sendMessage({ op: "menu", tabId: tab.id, info: { menuItemId: "${item}", pageUrl: tab.url, frameUrl: tab.url, editable: false, ...${JSON.stringify(extra)} } });`);
  const notice = async (): Promise<string> => JSON.parse(await extension(`return (await chrome.runtime.sendMessage({ op: "view" })).notice ?? "";`)) as string;
  const hubSent = () => readLogs(stand.layout.log, { sources: ["hub"] }).filter((record) => record.event === "browser_sent");

  await first.request("browser_open", { url: at("/words") });
  await until(async () => (await extension(`return (await chrome.tabs.query({ url: ${JSON.stringify(at("/words"))} })).length;`)) === "1", "the page is open");

  // no window works here yet: nothing sent, and the extension's window says so
  await choose("selection", at("/words"));
  await until(() => hubSent().some((record) => record.window === false), "the hub had no window to send to");
  await until(async () => /no harness window/.test(await notice()), "the extension's window says why");
  assert.equal(firstGot.length + secondGot.length, 0);

  // the second window, then the first: the first works here now
  await second.request("client_active", {});
  await first.request("client_active", {});
  await choose("selection", at("/words"));
  await until(() => firstGot.length === 1, "the first window got it");
  assert.deepEqual(firstGot[0], [{ kind: "text", text: "hello world" }]);
  assert.equal(secondGot.length, 0, "the window that is not worked in gets nothing");

  await choose("link", at("/words"), { linkUrl: "https://example.test/linked" });
  await until(() => firstGot.length === 2, "the link");
  assert.deepEqual(firstGot[1], [{ kind: "url", url: "https://example.test/linked" }]);
  await choose("page", at("/words"));
  await until(() => firstGot.length === 3, "the page's address");
  assert.deepEqual(firstGot[2], [{ kind: "url", url: at("/words") }]);

  // what is in sight: a picture the hub keeps, taken by its id
  await choose("visible", at("/words"));
  await until(() => firstGot.length === 4, "the picture");
  const visible = firstGot[3]?.[0];
  assert.ok(visible?.kind === "file" && visible.mime === "image/png" && visible.cut === undefined, JSON.stringify(visible));
  const got = await first.request("browser_item_get", { id: visible.id });
  assert.equal(Buffer.from(got.base64, "base64").subarray(1, 4).toString(), "PNG");
  const { path } = await first.request("browser_item_attach", { id: visible.id, session: "s1" });
  assert.match(path, /attachments\/s1\/.+\.png$/);

  // a whole page taller than a picture holds: cut, and said so
  await first.request("browser_open", { url: at("/tall") });
  await until(async () => (await extension(`return (await chrome.tabs.query({ url: ${JSON.stringify(at("/tall"))} })).length;`)) === "1", "the tall page is open");
  await choose("whole", at("/tall"));
  await until(() => firstGot.length === 5, "the whole page");
  const whole = firstGot[4]?.[0];
  assert.ok(whole?.kind === "file" && whole.cut === true, JSON.stringify(whole));
  assert.equal(secondGot.length, 0);
  assert.ok(hubSent().every((record) => !JSON.stringify(record).includes("hello world")), "never what was sent in the log");
});

test("a window takes it into the message of the session it shows, never sent: a text as it is, a picture among the session's attachments; no session shown: it says so", async () => {
  const site = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(PAGE));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/words`;
  const stand = await createStand({ name: "default" });
  closing.push(() => stand.down());
  const client = new ClientModel(memoryStore());
  closing.push(() => client.dispose());
  const said: string[] = [];
  client.log = new Logger("tui", (record: LogRecord) => (record.event === "status" ? said.push(String(record.message)) : undefined));
  await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
  const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
  const hub = client.connection("local");
  const choose = async (item: string): Promise<void> => {
    const answer = (await hub.request("browser_call", {
      caller: "test/a1",
      op: "run",
      script: `const pages = context.pages().filter((page) => page.url().startsWith("chrome-extension://"));
        const own = pages[0] ?? (await context.newPage());
        if (pages.length === 0) { await own.goto("chrome-extension://${EXTENSION_ID}/popup.html"); }
        return JSON.stringify(await own.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(url)} });
          return chrome.runtime.sendMessage({ op: "menu", tabId: tab.id, info: { menuItemId: "${item}", pageUrl: tab.url, frameUrl: tab.url, editable: false } });
        }, undefined, { isolatedContext: false }));`,
    })) as { content: { text?: string }[] };
    assert.doesNotMatch(answer.content[0]?.text ?? "", /^Error/);
  };
  await hub.request("browser_open", { url });

  // the window's operator acts in it, no session shown: it says so
  workbench.operatorActs();
  await choose("selection");
  await until(() => said.includes("open a session to send to"), "the window says where it would go");

  // a session shown: into its message, at its end
  const tab = await workbench.newTab("local", stand.project);
  assert.ok(tab !== undefined);
  workbench.replaceDraft(tab, "look at");
  await choose("selection");
  await until(() => workbench.draftText(tab) === "look at hello world", "the selection in the message");
  await choose("visible");
  await until(() => /^look at hello world @\S+\.png$/.test(workbench.draftText(tab)), "the picture's path in the message");
  const path = /@(\S+\.png)$/.exec(workbench.draftText(tab))?.[1] ?? "";
  assert.ok(path.includes(`/attachments/${tab.sessionId}/`), path);
  assert.ok([...client.full.values()].every((model) => !JSON.stringify(model.items).includes("hello world")), "nothing was sent to the model");
});
