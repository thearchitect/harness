/**
 * The browser MCP server and the machine's browser host behind it: the pure parts, then the server
 * over stdio as an agent runs it — a client of a stand's hub (its unix socket), whose browser host
 * runs the bundle's browser ($HARNESS_MANIFEST, as nix/check.sh's shell sets it) headless, offline
 * on data: pages.
 *
 * - A session's own profile: no automation marks, the page stays, a screenshot, a closed browser
 *   reopened with a note, a failing script, no window without a display.
 * - The machine's browser: a caller works in a tab of its own that stays; the operator's tab is
 *   theirs (a dialog left to them, `active` names it); a dialog of the caller's tab is dismissed and
 *   told; a link the operator follows opens in it in front, at its launch too.
 */

import { McpClient, StdioTransport, type CallToolResult } from "@earendil-works/pi-mcp";
import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { HubConnection } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";
import YAML from "yaml";
import { bundledBin } from "#testkit/capture/rasterize.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { instructions, type McpToolTexts } from "#extension/core/instruction-sets.ts";
import { BROWSER_TEXTS_ENV } from "#protocol/browsers.ts";
import { readLogs } from "#hub/log-files.ts";
import { closeHeld } from "#extension/browser/holder.ts";
import { browserExecutable, majorVersion, regularUserAgent, reopenedNote, screenNow, toContent } from "#extension/browser/browser.ts";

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

  test("screenNow: macOS always; Linux its own session, else its user's graphical session from their service manager, else none", async () => {
    const asked: Record<string, string>[] = [];
    const manager = (answer: string | undefined) => async (env: Record<string, string>) => {
      asked.push(env);
      return answer;
    };
    assert.deepEqual(await screenNow("darwin", {}, 501, manager(undefined)), { env: {} });
    assert.deepEqual(await screenNow("linux", { DISPLAY: ":1" }, 1000, manager(undefined)), { env: {} }, "inside the session");
    assert.equal(asked.length, 0, "nobody asked while the process has its session");

    // a system service: the session's display and bus, as the session imported them
    const session = "LANG=C\nDISPLAY=:0\nXAUTHORITY=/home/u/.Xauthority\nDBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus\nXDG_CURRENT_DESKTOP=i3\nPATH=/x\n";
    assert.deepEqual(await screenNow("linux", {}, 1000, manager(session)), {
      env: { DISPLAY: ":0", XAUTHORITY: "/home/u/.Xauthority", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", XDG_CURRENT_DESKTOP: "i3" },
    });
    assert.deepEqual(asked.at(-1), { XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" });
    // no graphical session (a server), or no manager: headless
    assert.equal(await screenNow("linux", {}, 1000, manager("LANG=C\nXDG_RUNTIME_DIR=/run/user/1000\n")), undefined);
    assert.equal(await screenNow("linux", {}, 1000, manager(undefined)), undefined);
    assert.equal(await screenNow("win32", {}, 0, manager(session)), undefined);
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

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "browser-mcp.ts");
const manifest = (): { bin: Record<string, string> } => JSON.parse(readFileSync(process.env.HARNESS_MANIFEST ?? "", "utf8")) as { bin: Record<string, string> };

describe("its texts", () => {
  test("without its tools' texts it does not start, and says which are missing", () => {
    const env = { HOME: "/nonexistent", PATH: process.env.PATH ?? "", HARNESS_HOME: "/nonexistent", HARNESS_CALLER: "test/a1" };
    const none = spawnSync(manifest().bin.node, [SERVER], { env, encoding: "utf8", input: "" });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /HARNESS_BROWSER_TEXTS holds no JSON in base64/);

    const { show: _show, ...partial } = instructions().mcpTools("browser");
    const lacking = spawnSync(manifest().bin.node, [SERVER], { env: { ...env, [BROWSER_TEXTS_ENV]: Buffer.from(JSON.stringify(partial)).toString("base64") }, encoding: "utf8", input: "" });
    assert.equal(lacking.status, 1);
    assert.match(lacking.stderr, /lacks the texts of show$/m);
  });
});

/** The browser server as an agent of a stand runs it, for a caller: its texts the current set's, unless given. */
async function browserServer(stand: Stand, caller: string, texts: McpToolTexts = instructions().mcpTools("browser")): Promise<McpClient> {
  // no deadline of the client's own: a hang is the watchdog's (the stand's hub stops, and the calls fail)
  const connected = new McpClient({ name: "browser-test", version: "1.0.0", requestTimeoutMs: Number.POSITIVE_INFINITY });
  await connected.connect(
    new StdioTransport({
      command: manifest().bin.node,
      args: [SERVER],
      env: { HOME: stand.root, PATH: process.env.PATH ?? "", HARNESS_HOME: stand.dataDir, HARNESS_CALLER: caller, [BROWSER_TEXTS_ENV]: Buffer.from(JSON.stringify(texts)).toString("base64") },
      inheritEnv: false,
    }),
  );
  return connected;
}

const text = (result: CallToolResult): string => result.content.map((block) => (block.type === "text" ? block.text : `[${block.type}]`)).join("\n");

/** A tab as the `tabs` answer lists it (its YAML). */
type TabRow = { id: string; owner: string; model_attached: boolean; title: string; url: string };

/** The tabs a caller's `tabs` lists: none when it answers "No tabs.". */
async function tabsOf(caller: McpClient): Promise<TabRow[]> {
  const parsed = YAML.parse(text(await caller.callTool("tabs", {}))) as { tabs?: TabRow[] } | string | null;
  return typeof parsed === "object" && parsed !== null ? (parsed.tabs ?? []) : [];
}

/** The operator's tab of that title, if `tabs` lists it. */
async function operatorTab(caller: McpClient, title: string): Promise<TabRow | undefined> {
  return (await tabsOf(caller)).find((tab) => tab.owner === "operator" && tab.title === title);
}

describe("the server and the browser host", () => {
  let stand: Stand;
  let hub: HubConnection;
  let client: McpClient;
  /** A second session's server: another caller. */
  let other: McpClient;
  const serverFor = (caller: string): Promise<McpClient> => browserServer(stand, caller);

  before(async () => {
    // the stand's hub starts its browser host with the bundle's browser (the stand's own default)
    stand = await createStand({});
    hub = await stand.connect("unix");
    client = await serverFor("test/a1");
    other = await serverFor("test/a2");
  });

  // a test that failed shows what the browser host did meanwhile (its log in the hub's)
  afterEach((context) => {
    if (context.passed) {
      // nothing to tell
    } else {
      const records = readLogs(stand.layout.log, { sources: ["browser"] }).slice(-60);
      context.diagnostic(`the browser host's last records:\n${records.map((record) => JSON.stringify(record)).join("\n")}`);
    }
  });

  after(async () => {
    await client.close();
    await other.close();
    await stand.down();
  });

  test("lists run, show and tabs, in the words of the instruction set it was given", async () => {
    const texts = instructions().mcpTools("browser");
    const tools = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["run", "show", "tabs"]);
    const run = tools.find((tool) => tool.name === "run");
    assert.equal(run?.description, texts.run?.description);
    assert.equal((run?.inputSchema.properties as Record<string, { description?: string }> | undefined)?.["secrets"]?.description, texts.run?.parameters?.secrets);

    // another set's words are that set's
    const own = await browserServer(stand, "test/a3", { ...texts, tabs: { description: "Tabs in another set's words." } });
    assert.equal((await own.listTools()).find((tool) => tool.name === "tabs")?.description, "Tabs in another set's words.");
    await own.close();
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
      // closed as the operator's Cmd+Q does (the browser's own close)
      const closing = await client.callTool("run", { profile: profile(), url, script: 'await (await context.newCDPSession(page)).send("Browser.close").catch(() => undefined); return "closing";' });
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

  describe("the machine's browser", () => {
    test("a caller's own tab stays between calls", async () => {
      const first = await client.callTool("run", { url: "data:text/html,<p id=x>own</p>", script: "return page.url();" });
      assert.equal(first.isError, undefined, text(first));
      assert.equal(text(await client.callTool("run", { script: 'return await page.locator("#x").textContent();' })), "own");
    });

    test("the operator's tab is theirs: active names it, its dialog is left to them; the caller's dialog is dismissed and told", async () => {
      // the operator's tab on a page of theirs, loaded: not Chrome's new tab page still loading, from
      // which a navigation rarely leaves Patchright's title() in the page's old context (Linux)
      await hub.request("browser_open", { url: "data:text/html,<title>theirs</title>" });
      await until(async () => (await operatorTab(client, "theirs")) !== undefined, "the operator's tab loaded");
      // and in front, as the browser's extension tells it: until it has told so, `active` is the tab in
      // front before (Chrome's start page), told a moment earlier
      await until(async () => text(await client.callTool("run", { tab: "active", script: "return await page.title();" })) === "theirs", "the operator's tab told in front");
      const listed = await tabsOf(client);
      const tabs = JSON.stringify(listed);
      assert.ok(listed.some((tab) => tab.owner === "you"), tabs);
      assert.ok(listed.some((tab) => tab.owner === "operator"), tabs);
      const active = await client.callTool("run", { tab: "active", script: 'await page.goto("data:text/html,<title>operator</title>"); return await page.title();' });
      // the browser's own account of the tabs it asked, when they did not answer as expected
      const told = (): string =>
        readLogs(stand.layout.log, { sources: ["browser"] })
          .filter((record) => /tab_|browser_launch|browser_exit/.test(String(record.event)))
          .map((record) => JSON.stringify(record))
          .join("\n");
      assert.equal(text(active), "operator", `${tabs}\n${told()}`);

      // the alert holds the page's script until it is answered: dismissed, the evaluate returns
      const dialog = await client.callTool("run", { script: 'await page.evaluate(() => alert("hello")); return "asked";' });
      assert.equal(dialog.isError, undefined, text(dialog));
      assert.match(text(dialog), /alert dialog of tab t\d+ was dismissed: hello\nasked/);
      assert.equal(text(await client.callTool("run", { script: "return 1;" })), "1", "told once");

      // the caller's tab is a background tab of the operator's window: the operator's stays the one in sight
      const windowOf = 'const session = await context.newCDPSession(page); const { windowId } = await session.send("Browser.getWindowForTarget"); await session.detach(); return String(windowId);';
      const own = text(await client.callTool("run", { script: windowOf }));
      assert.equal(text(await client.callTool("run", { tab: "active", script: windowOf })), own, "one window");
      assert.equal(text(await client.callTool("run", { tab: "active", script: "return await page.title();" })), "operator", "the operator's tab in sight");
    });

  });

  describe("the model attached to the tabs it works in, and no other", () => {
    /** The tab of tabs() whose title is `title`. */
    const tabTitled = async (caller: McpClient, title: string): Promise<TabRow | undefined> => (await tabsOf(caller)).find((tab) => tab.title === title);
    const idOf = (tab: TabRow | undefined): string => tab?.id ?? "";

    test("its own tab stays attached; an operator's tab it named is attached for that call alone; a tab it makes is its own", async () => {
      const operator = await tabTitled(client, "operator");
      assert.deepEqual([operator?.owner, operator?.model_attached], ["operator", false], "the operator's tab, attached for the call that named it, is not any more");
      const made = await client.callTool("run", { script: 'const made = await context.newPage(); await made.goto("data:text/html,<title>made</title>"); return "made";' });
      assert.equal(text(made), "made");
      const own = await tabTitled(client, "made");
      assert.deepEqual([own?.owner, own?.model_attached], ["you", true]);
      const theirs = await tabTitled(other, "made");
      assert.deepEqual([theirs?.owner, theirs?.model_attached], ["test/a1", true], "another caller's: a model is attached to it, not this one");
    });

    test("Memory Saver discards an operator's tab while a model works in its own: the tab keeps its id, a call on it loads it again behind the tab in sight", async () => {
      // the operator's tab behind another one (a tab in sight is not discarded): the model's own, brought to the front
      const shownOwn = await client.callTool("show", {});
      assert.equal(shownOwn.isError, undefined, text(shownOwn));
      const before = idOf(await tabTitled(client, "operator"));

      // another model's own tab: chrome://discards (the profile's start lets it open); the operator's tabs are not attached
      const discarded = await other.callTool("run", {
        // the page clicks "Urgent Discard" on a hidden tab of the operator as soon as its table lists one
        script: [
          // its document is enough: the table fills in by itself, frame by frame
          'await page.goto("chrome://discards", { waitUntil: "commit" });',
          // (its table, when 600 frames show none: what it lists instead)
          "const title = await page.evaluate(() => new Promise((resolve) => { let frames = 0; const rows = () => { const all = []; const walk = (node) => { for (const element of node.querySelectorAll('*')) { all.push(element); if (element.shadowRoot) walk(element.shadowRoot); } }; walk(document); return all.filter((element) => element.tagName === 'TR'); }; const tick = () => { frames += 1; const found = rows().find((candidate) => / hidden /.test(candidate.innerText.replace(/\\s+/g, ' ')) && /operator/.test(candidate.innerText)); if (found !== undefined) { const title = 'operator'; [...found.querySelectorAll('*')].find((element) => /urgent discard/i.test(element.textContent) && element.children.length === 0).click(); resolve(title); } else if (frames > 600) { resolve('none hidden: ' + rows().map((row) => row.innerText.replace(/\\s+/g, ' ')).join(' | ')); } else { requestAnimationFrame(tick); } }; tick(); }));",
          "return title;",
        ].join("\n"),
      });
      const title = text(discarded);
      assert.equal(title, "operator", title);

      // the discarded tab, a new target, keeps its id; a call on it loads it again in the background
      const browserEvents = (): string[] => readLogs(stand.layout.log, { sources: ["browser"] }).map((record) => String(record.event));
      await until(() => browserEvents().includes("tab_discarded"), "the host saw the discard");
      assert.equal(idOf(await tabTitled(client, "operator")), before, "the same id");
      const loaded = await client.callTool("run", { tab: before, script: 'await page.waitForLoadState(); return JSON.stringify([await page.title(), await page.evaluate(() => document.wasDiscarded)]);' });
      assert.equal(text(loaded), JSON.stringify(["operator", true]), text(loaded));
      assert.ok(browserEvents().includes("tab_woken"), "woken");
      // the tab in the operator's sight stays: the model's own, brought there above
      assert.equal(text(await client.callTool("run", { script: "return await page.evaluate(() => document.visibilityState);" })), "visible");
    });

    test("a dialog of an operator's tab, open while no model is attached, stands in no model's way; one of its own tab is dismissed and told", async () => {
      const behind = idOf(await tabTitled(client, "operator"));
      // the alert comes in the page's next task (a message to itself): after the evaluate answered,
      // before the call ends (its dialog event waited for: open when the call is over)
      const later = (message: string): string =>
        `const opened = page.waitForEvent("dialog"); await page.evaluate(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => alert(${JSON.stringify(message)}); channel.port2.postMessage(0); }); await opened; return "set";`;
      await client.callTool("run", { tab: behind, script: later("the operator's") });
      assert.equal(text(await client.callTool("run", { script: "return 2;" })), "2", "its own tab answers");
      const blocked = await client.callTool("run", { tab: behind, script: "return await page.title();" });
      assert.match(text(blocked), /does not answer/);

      // its own tab's dialog is dismissed as it opens: told with that call's result, or the next one's
      const told: string[] = [text(await client.callTool("run", { script: later("its own") }))];
      await until(async () => {
        if (told.some((result) => /alert dialog of tab t\d+ was dismissed: its own/.test(result))) {
          return true;
        } else {
          // not yet told: the next call takes what is
          told.push(text(await client.callTool("run", { script: "return 3;" })));
          return false;
        }
      }, "its own tab's dialog told");
    });
  });
});

describe("a new browser of the machine", () => {
  test("keeps what it was seeded with once Chrome has run it; on macOS it answers to the privacy checks itself", async () => {
    const stand = await createStand({});
    try {
      const hub = await stand.connect("unix");
      await hub.request("browser_open", {});
      const dir = stand.layout.browserProfile;
      const holder = bundledBin("browserHolder");
      if (process.platform === "darwin" && holder !== undefined) {
        const chrome = execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" })
          .split("\n")
          .find((line) => line.includes(`--user-data-dir=${dir}`) && !line.includes("--type=") && !line.includes("harness-browser-holder"));
        const pid = /^\s*(\d+)/.exec(chrome ?? "")?.[1];
        assert.ok(pid !== undefined, "the browser's process");
        assert.equal(execFileSync(holder, ["--responsible", pid], { encoding: "utf8" }).trim(), pid, "its own responsible process");
      } else {
        // no privacy checks of the kind on this system
      }
      // the hub stops and the browser stays; closed as Chrome closes, its preferences written, its holder ends with it
      await stand.stop();
      assert.ok(await closeHeld(stand.dataDir), "it ran on");
      await until(() => readLogs(stand.layout.log, { sources: ["browser-holder"] }).some((record) => record.event === "holder_end"), "the holder ends");
    } finally {
      await stand.stop();
    }
    const preferences = JSON.parse(readFileSync(join(stand.layout.browserProfile, "Default", "Preferences"), "utf8")) as Record<string, any>;
    // the host's log in the hub's: the launch; the holder's: Chrome's end
    const logged = readLogs(stand.layout.log, { sources: ["browser", "browser-holder"] });
    await stand.down();
    const launch = logged.find((record) => record.event === "browser_launch");
    assert.equal(launch?.kind, "persistent");
    assert.equal(launch?.held, true);
    // Chrome ended by its own exit, not a signal; not its code: a close harness asked for may end in
    // Chrome's own teardown watchdog (RESULT_CODE_HUNG, 2) on a loaded machine, after the profile is
    // written — the profile's exit type below is what proves the close
    const exit = logged.find((record) => record.event === "chrome_exit");
    assert.equal(typeof exit?.code, "number", `Chrome ended by its own exit: ${JSON.stringify(exit)}`);
    assert.equal(preferences.browser?.theme?.color_scheme2, 2, "dark");
    assert.equal(preferences.vertical_tabs?.enabled, true, "tabs on the side");
    assert.equal(preferences.browser?.show_forward_button, true);
    assert.equal(preferences.browser?.check_default_browser, false, "not asking to be the default");
    assert.equal(preferences.bookmark_bar?.show_on_all_tabs, true);
    assert.equal(preferences.translate?.enabled, false);
    assert.equal(preferences.credentials_enable_service, false);
    assert.equal(preferences.performance_tuning?.high_efficiency_mode?.state, 2, "Memory Saver");
    assert.equal(preferences.performance_tuning?.high_efficiency_mode?.aggressiveness, 2);
    assert.equal(preferences.performance_tuning?.battery_saver_mode?.state, 2, "Energy Saver on battery");
    assert.equal(preferences.profile?.exit_type, "Normal", "closed as Chrome closes, nothing reset");
  });

  test("opened again, it shows the operator's tabs it restores, and no window more", async () => {
    // a browser's first life: the operator's tab, closed as Chrome closes (its session written)
    const first = await createStand({});
    const profile = first.layout.browserProfile;
    // the servers' processes live as long as their input: closed whatever the test found
    let firstClient: McpClient | undefined;
    try {
      const hub = await first.connect("unix");
      await hub.request("browser_open", {});
      const client = (firstClient = await browserServer(first, "test/a1"));
      const set = await client.callTool("run", { tab: "active", script: 'await page.goto("data:text/html,<title>kept</title>"); return await page.title();' });
      assert.equal(text(set), "kept");
    } finally {
      await firstClient?.close();
      await first.stop();
      // the browser outlives its hub: closed as Chrome closes, its session written
      await closeHeld(first.dataDir);
    }

    // opened again on the same profile: the restored tab, nothing made beside it
    const again = await createStand({});
    let againClient: McpClient | undefined;
    try {
      cpSync(profile, again.layout.browserProfile, { recursive: true });
      const hub = await again.connect("unix");
      await hub.request("browser_open", {});
      const client = (againClient = await browserServer(again, "test/a1"));
      const operatorTabs = async (): Promise<TabRow[]> => (await tabsOf(client)).filter((tab) => tab.owner === "operator");
      await until(async () => (await operatorTabs()).some((tab) => tab.title === "kept"), "the tab restored");
      assert.deepEqual(
        (await operatorTabs()).map((tab) => [tab.title, tab.url]),
        [["kept", "data:text/html,<title>kept</title>"]],
        "the restored tab alone",
      );
      // opened while running: brought to the front, still nothing made
      await hub.request("browser_open", {});
      assert.equal((await operatorTabs()).length, 1);
    } finally {
      await againClient?.close();
      await again.down();
      await first.down();
    }
  });

  test("a link the operator follows opens in it, a tab of theirs: at its launch, and in front while it runs", async () => {
    const stand = await createStand({});
    // the server's process lives as long as its input: closed whatever the test found
    let client: McpClient | undefined;
    try {
      const hub = await stand.connect("unix");
      await hub.request("browser_open", { url: "data:text/html,<title>at launch</title>" });
      const caller = (client = await browserServer(stand, "test/a1"));
      await until(async () => (await operatorTab(caller, "at launch")) !== undefined, "the link's tab, the operator's");
      await hub.request("browser_open", { url: "data:text/html,<title>followed</title>" });
      // its page loads after the tab is made: the title comes with it
      await until(async () => (await operatorTab(caller, "followed")) !== undefined, "the followed link's tab, the operator's");
      assert.equal(text(await caller.callTool("run", { tab: "active", script: "return await page.title();" })), "followed", "the tab in sight");
    } finally {
      await client?.close();
      await stand.down();
    }
  });
});
