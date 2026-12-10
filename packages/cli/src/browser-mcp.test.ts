/**
 * The browser MCP server and the machine's browser host behind it: the pure parts, then the server
 * over stdio as an agent runs it — a client of a stand's hub (its unix socket), whose browser host
 * runs the bundle's browser ($HARNESS_MANIFEST, as nix/check.sh's shell sets it) headless, offline
 * on data: pages.
 *
 * - A session's own profile: no automation marks, the page stays, a screenshot, a closed browser
 *   reopened with a note, a failing script, no window without a display.
 * - The machine's browsers: `default` is there; a caller works in a tab of its own that stays; the
 *   operator's tab is theirs (a dialog left to them, `active` names it); a dialog of the caller's
 *   tab is dismissed and told; the operator makes, renames and removes browsers, `default` stays.
 */

import { McpClient, StdioTransport, type CallToolResult } from "@earendil-works/pi-mcp";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { HubConnection } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { browserExecutable, canShowWindow, majorVersion, regularUserAgent, reopenedNote, toContent } from "#extension/browser/browser.ts";

describe("pure parts", () => {
  test("browserExecutable: the user's browser wins over the bundled one", () => {
    assert.deepEqual(browserExecutable({ HARNESS_BROWSER: "/own", HARNESS_BUNDLED_BROWSER: "/bundled" }), { path: "/own" });
    assert.deepEqual(browserExecutable({ HARNESS_BUNDLED_BROWSER: "/bundled" }), { path: "/bundled" });
    assert.ok("problem" in browserExecutable({}));
  });

  test("majorVersion reads Chromium and Chrome version lines", () => {
    assert.deepEqual(majorVersion("Chromium 157.0.8103.50 \n"), { major: "157" });
    assert.deepEqual(majorVersion("Google Chrome 157.0.8103.51"), { major: "157" });
    assert.ok("problem" in majorVersion("no version here"));
  });

  test("regularUserAgent per platform, never headless", () => {
    assert.equal(
      regularUserAgent("157", "linux", "x64"),
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
    );
    assert.match(regularUserAgent("157", "linux", "arm64"), /\(X11; Linux aarch64\)/);
    assert.match(regularUserAgent("157", "darwin", "arm64"), /\(Macintosh; Intel Mac OS X 10_15_7\)/);
    assert.throws(() => regularUserAgent("157", "win32", "x64"), /unsupported platform/);
  });

  test("canShowWindow: Linux needs a display, macOS always has one", () => {
    assert.equal(canShowWindow("linux", {}), false);
    assert.equal(canShowWindow("linux", { DISPLAY: ":0" }), true);
    assert.equal(canShowWindow("darwin", {}), true);
  });

  test("toContent: text, images, JSON, nothing", () => {
    assert.deepEqual(toContent("hi"), { type: "text", text: "hi" });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    assert.deepEqual(toContent(png), { type: "image", data: png.toString("base64"), mimeType: "image/png" });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    assert.deepEqual(toContent(jpeg), { type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" });
    assert.throws(() => toContent(Buffer.from([1, 2, 3, 4])), /not a PNG or JPEG/);
    assert.deepEqual(toContent({ a: 1 }), { type: "text", text: '{\n  "a": 1\n}' });
    assert.deepEqual(toContent(undefined), { type: "text", text: "(the script returned nothing)" });
    assert.throws(() => toContent(() => 1), /no JSON form/);
  });
});

describe("the server and the browser host", () => {
  const manifest = JSON.parse(readFileSync(process.env.HARNESS_MANIFEST ?? "", "utf8")) as { bin: Record<string, string> };
  const server = join(dirname(fileURLToPath(import.meta.url)), "browser-mcp.ts");
  let stand: Stand;
  let hub: HubConnection;
  let client: McpClient;

  before(async () => {
    // the stand's hub starts its browser host with the bundle's browser (the stand's own default)
    stand = await createStand({});
    hub = await stand.connect("unix");
    client = new McpClient({ name: "browser-test", version: "1.0.0", requestTimeoutMs: 60_000 });
    await client.connect(
      new StdioTransport({
        command: manifest.bin.node,
        args: [server],
        env: { HOME: stand.root, PATH: process.env.PATH ?? "", HARNESS_HOME: stand.dataDir, HARNESS_CALLER: "test/a1" },
        inheritEnv: false,
      }),
    );
  });

  after(async () => {
    await client.close();
    await stand.down();
  });

  const text = (result: CallToolResult): string => result.content.map((block) => (block.type === "text" ? block.text : `[${block.type}]`)).join("\n");

  test("lists list, run, show and tabs", async () => {
    assert.deepEqual((await client.listTools()).map((tool) => tool.name).sort(), ["list", "run", "show", "tabs"]);
  });

  describe("a session's own profile", () => {
    const profile = (): string => join(stand.root, "profile");

    test("run: no automation marks, the regular user agent", async () => {
      const result = await client.callTool("run", {
        profile: profile(),
        url: "data:text/html,<p id=x>one</p>",
        script: "return { webdriver: await page.evaluate(() => navigator.webdriver), ua: await page.evaluate(() => navigator.userAgent) };",
      });
      assert.equal(result.isError, undefined, text(result));
      const seen = JSON.parse(text(result)) as { webdriver: boolean; ua: string };
      assert.equal(seen.webdriver, false);
      assert.doesNotMatch(seen.ua, /Headless/);
      assert.match(seen.ua, /Chrome\/\d+\.0\.0\.0/);
    });

    test("run: the page stays open between calls; a screenshot comes back as an image", async () => {
      const first = await client.callTool("run", {
        profile: profile(),
        url: "data:text/html,<p id=x>one</p>",
        script: 'await page.evaluate(() => { document.getElementById("x").textContent = "two"; }); return "changed";',
      });
      assert.equal(first.isError, undefined, text(first));
      assert.equal(text(await client.callTool("run", { profile: profile(), script: 'return await page.locator("#x").textContent();' })), "two");
      assert.equal((await client.callTool("run", { profile: profile(), script: "return await page.screenshot();" })).content[0]?.type, "image");
    });

    test("run: a browser closed in the meantime reopens headless at its last page, with a note", async () => {
      const url = "data:text/html,<p id=x>before close</p>";
      const closing = await client.callTool("run", { profile: profile(), url, script: "await context.close();" });
      assert.equal(closing.isError, undefined, text(closing));
      const reopened = await client.callTool("run", { profile: profile(), script: "return page.url();" });
      assert.deepEqual(reopened.content, [
        { type: "text", text: reopenedNote(url) },
        { type: "text", text: url },
      ]);
    });

    test("run: a failing script is an error result; show: no window where the browsers are headless", async () => {
      const failed = await client.callTool("run", { profile: profile(), script: 'throw new Error("boom");' });
      assert.equal(failed.isError, true);
      assert.match(text(failed), /boom/);
      const shown = await client.callTool("show", { profile: profile() });
      assert.equal(shown.isError, true);
      assert.match(text(shown), /no display/);
    });
  });

  describe("the machine's browsers", () => {
    test("default is there; a caller's own tab stays between calls", async () => {
      assert.equal(text(await client.callTool("list", {})), "default");
      const first = await client.callTool("run", { url: "data:text/html,<p id=x>own</p>", script: "return page.url();" });
      assert.equal(first.isError, undefined, text(first));
      assert.equal(text(await client.callTool("run", { script: 'return await page.locator("#x").textContent();' })), "own");
      assert.equal(text(await client.callTool("list", {})), "default (open)");
    });

    test("the operator's tab is theirs: active names it, its dialog is left to them; the caller's dialog is dismissed and told", async () => {
      await hub.request("browser_open", {});
      const tabs = text(await client.callTool("tabs", {}));
      assert.match(tabs, /yours/);
      assert.match(tabs, /operator/);
      const active = await client.callTool("run", { tab: "active", script: 'await page.goto("data:text/html,<title>operator</title>"); return await page.title();' });
      assert.equal(text(active), "operator");

      // the alert holds the page's script until it is answered: dismissed, the evaluate returns
      const dialog = await client.callTool("run", { script: 'await page.evaluate(() => alert("hello")); return "asked";' });
      assert.equal(dialog.isError, undefined, text(dialog));
      assert.match(text(dialog), /alert dialog of tab t\d+ was dismissed: hello\nasked/);
      assert.equal(text(await client.callTool("run", { script: "return 1;" })), "1", "told once");
    });

    test("the operator makes, renames and removes browsers; default stays; a name taken is refused", async () => {
      const made = await hub.request("browser_create", { name: "work" });
      const work = made.browsers.find((browser) => browser.name === "work");
      assert.ok(work !== undefined);
      await assert.rejects(hub.request("browser_create", { name: "work" }), /work is taken/);
      await assert.rejects(hub.request("browser_create", { name: "a/b" }), /without \/ and @/);
      const renamed = await hub.request("browser_rename", { id: work.id, name: "shop" });
      assert.deepEqual(
        renamed.browsers.map((browser) => browser.name),
        ["default", "shop"],
      );
      await assert.rejects(hub.request("browser_rename", { id: "default", name: "main" }), /default keeps its name/);
      await assert.rejects(hub.request("browser_remove", { id: "default" }), /default stays/);
      const unknown = await client.callTool("run", { browser: "nowhere", script: "return 1;" });
      assert.match(text(unknown), /no browser nowhere on this machine \(default, shop\)/);
      const removed = await hub.request("browser_remove", { id: work.id });
      assert.deepEqual(
        removed.browsers.map((browser) => browser.name),
        ["default"],
      );
    });
  });
});
