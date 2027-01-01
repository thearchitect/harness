// The app's web build against a hub (plan 10, 16.4): a message from the field gets its answer;
// the gate asks in the editor's place and Allow lets the change through; the TUI and the web show
// the same tabs, glyphs and items — compared by meaning, never by pixels.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { layoutOf } from "#protocol/layout.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import { prepare, svg } from "#client/diagrams/mermaid.ts";
import { WebDriver, type WebScreen } from "#testkit/drivers/web.ts";
import { png } from "#testkit/fixtures/png.ts";
import { readLogs } from "#hub/log-files.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

const unavailable = WebDriver.available();

export const scenario = defineScenario({
  name: "web app",
  clients: { web: { kind: "web" }, tui: { kind: "tui" } },
  steps: [
    {
      name: "the TUI's new session is its window's alone until its first message; then the web shows it too",
      async run({ stand, clients: { web, tui } }) {
        // the TUI's session has its agent: whether it joins the workspace is decided; the hub's workspace is the source
        await until(() => tui.workbench.activeTab()?.agent !== undefined, "the TUI's new session has its agent");
        assert.deepEqual((await tui.client.homeRequest("workspace_get", {})).entries, [], "a session without a message stays in its window");
        assert.equal((await web.screen()).tabs.length, 0);
        stand.script([{ text: "hello from the tui" }]);
        await tui.type("hello");
        await tui.submit();
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        // the web window, without tabs, chose a new session's folder; Esc goes to the session there now
        assert.equal((await web.screen()).editor, "hint");
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.active === 0 && screen.editor === "editor");
      },
    },
    {
      name: "the page names harness's icons, and the hub serves them",
      async run({ clients: { web } }) {
        // the home screen's icon as the page names it; the favicon is the build's (the page draws its own over it while sessions wait)
        const touch = await watched(web.page.locator('link[rel="apple-touch-icon"]').getAttribute("href"), "the page's apple-touch-icon link");
        assert.equal(touch, "/apple-touch-icon.png");
        for (const href of [touch, "/favicon.ico"]) {
          const served = await watched(web.page.request.get(new URL(href, web.page.url()).toString()), `the hub serving ${href}`);
          assert.equal(served.status(), 200, href);
          assert.match(served.headers()["content-type"] ?? "", /^image\//, href);
        }
      },
    },
    {
      name: "a message from the field gets its answer",
      async run({ stand, clients: { web } }) {
        stand.script([{ text: "the web answer is seven" }]);
        await web.waitForScreen((screen) => screen.tabs.length > 0 && screen.editor === "editor");
        await web.type("what is the answer?");
        await web.submit();
        await web.see(web.page.getByText("the web answer is seven"));
        assert.match(await web.aria(), /what is the answer\?/);
      },
    },
    {
      name: "a message queued while the model works comes back into the field by a click on the queue",
      async run({ stand, clients: { web } }) {
        // the run waits at a bash call until the test lets it go
        const go = join(stand.project, "web-queue-go");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: `while [ ! -f ${go} ]; do sleep 0.05; done`, timeout_seconds: 600 } }] }, { text: "waited in the web" }]);
        await web.type("wait for me");
        await web.submit();
        await web.waitForText((text) => text.includes("web-queue-go")); // its bash call is on
        await web.type("take this back");
        await web.submit();
        const queue = web.page.getByRole("button", { name: "Edit the queued messages" });
        await queue.waitFor();
        await queue.click();
        const field = web.page.getByRole("textbox", { name: "Message" });
        await until(async () => (await field.inputValue()) === "take this back", "the queued message back in the field");
        await queue.waitFor({ state: "detached" });
        writeFileSync(go, "");
        await web.see(web.page.getByText("waited in the web"));
        assert.ok(!JSON.stringify(stand.requests().at(-1)).includes("take this back"), "the model never got it");
        await field.fill("");
      },
    },
    {
      name: "the gate asks in the editor's place; Allow lets the change through",
      async run({ stand, clients: { web } }) {
        const target = join(stand.project, "from-web.txt");
        stand.script([{ toolCalls: [{ name: "write", args: { path: target, content: "web" } }] }, { text: "written" }]);
        await web.type("!write the file");
        await web.submit();
        await web.waitForScreen((screen) => screen.editor === "interaction");
        // the page's title counts the sessions waiting for the operator
        await web.page.waitForFunction(() => document.title === "◆ 1 · harness");
        await web.page.getByRole("button", { name: "Allow", exact: true }).click();
        await web.see(web.page.getByText("written", { exact: true }));
        assert.equal(existsSync(target), true);
        // the write's row shows the file it wrote, as code (no diff of a file that is new)
        const row = await web.page.getByRole("button", { name: `write ${target}` }).locator("xpath=..").innerText();
        assert.match(row, /\nweb\b/);
        assert.doesNotMatch(row, /\+ web/);
      },
    },
    {
      name: "the address names the active session; a dropped file goes to the hub as @path",
      async run({ stand, clients: { web } }) {
        const screen = await web.screen();
        assert.match(new URL(web.page.url()).hash, new RegExp(`^#/test/`));
        assert.ok(screen.tabs.length > 0);
        const dropped = await web.page.evaluateHandle(() => {
          const transfer = new DataTransfer();
          transfer.items.add(new File(["dropped text"], "note.txt", { type: "text/plain" }));
          return transfer;
        });
        await web.page.dispatchEvent("body", "drop", { dataTransfer: dropped });
        const field = web.page.getByRole("textbox", { name: "Message" });
        await web.page.waitForFunction(() => (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value.includes("@") === true);
        const path = /@(\S+)/.exec(await field.inputValue())?.[1] ?? "";
        assert.ok(path.startsWith(stand.layout.attachments), path);
        assert.equal(readFileSync(path, "utf8"), "dropped text");
        await field.fill("");
        // a pasted image goes the same way
        await web.page.evaluate(() => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
          document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer }));
        });
        // kept by its content: the attachment's name is its hash
        await web.page.waitForFunction(() => /\/attachments\/[^/]+\/[0-9a-f]{64}\.png/.test((document.querySelector("textarea") as HTMLTextAreaElement | null)?.value ?? ""));
        await field.fill("");

        // harness's paste key (Alt+V; Ctrl+V on a Mac) reads the clipboard itself: its picture to the
        // hub as @path, its text into the field (the clipboard is the test's: outside the window)
        await web.page.evaluate(() => {
          const items = [
            new ClipboardItem({ "image/png": new Blob([new Uint8Array([137, 80, 78, 71, 1])], { type: "image/png" }) }),
            new ClipboardItem({ "text/plain": new Blob(["and its words"], { type: "text/plain" }) }),
          ];
          Object.defineProperty(navigator.clipboard, "read", { configurable: true, value: async () => items });
        });
        await field.focus();
        await web.page.keyboard.press("Alt+KeyV");
        await web.page.waitForFunction(() => {
          const value = (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value ?? "";
          return value.includes("and its words") && /\/attachments\/[^/]+\/[0-9a-f]{64}\.png/.test(value);
        });
        await field.fill("");
      },
    },
    {
      name: "an image of a row, pressed, is shown over the window as a dialog: Esc closes it, the run goes on",
      async run({ stand, clients: { web } }) {
        writeFileSync(join(stand.project, "shown.png"), png(64, 48));
        stand.script([{ toolCalls: [{ name: "read", args: { path: "shown.png" } }] }, { text: "looked at it", pause: "image looked" }]);
        await web.type("look at the picture");
        await web.submit();
        await web.waitForText((text) => text.includes("looked at it"));
        await web.page.getByLabel(/tool image \(press to enlarge\)/).last().click();
        await web.page.getByLabel("image shown").waitFor();
        assert.equal((await web.screen()).input, "image", "the picture owns the keyboard");
        await web.page.keyboard.press("Escape");
        await web.page.getByLabel("image shown").waitFor({ state: "detached" });
        assert.equal((await web.screen()).working, true, "Esc closed the picture, not the run");
        stand.open("image looked");
        await web.waitForScreen((screen) => !screen.working);
      },
    },
    {
      name: "the panel's HUB tab: adding a device shows its QR code and its link whole; Esc closes the dialog",
      async run({ stand, clients: { web } }) {
        const local = await stand.connect();
        await local.request("hub_network_set", { enabled: true, listen: "127.0.0.1:0" });
        const port = stand.hub.network.address()?.port;
        await local.request("hub_network_set", { url: `http://127.0.0.1:${port ?? 0}` });
        const field = web.page.getByRole("textbox", { name: "Message" });
        await field.fill("/panel keep.awake");
        await web.submit();
        const panel = web.page.getByRole("menu", { name: "harness panel" });
        await panel.getByRole("button", { name: "access", exact: true }).getByText("●━━  on").waitFor();
        // the providers' proxy switched: each press shows at once what is so now
        const proxied = panel.getByRole("button", { name: "proxy", exact: true });
        await proxied.click();
        await proxied.getByText("●━━  on").waitFor();
        await proxied.click();
        await proxied.getByText("━━○ off").waitFor();
        // its address: refused with credentials, why under it; left without Enter it has the hub's again
        const address = panel.getByRole("textbox", { name: "address", exact: true });
        await address.fill("http://user:secret@proxy.example:3128");
        await address.press("Enter");
        await panel.getByText(/an address with a password or token is changed by/).waitFor();
        await address.press("ArrowUp");
        await panel.getByText(/an address with a password or token is changed by/).waitFor({ state: "detached" });
        assert.equal(await address.inputValue(), "");
        assert.equal(await proxied.evaluate((node) => node === document.activeElement), true);
        await web.page.getByRole("button", { name: "+ add device" }).click();
        await web.page.getByRole("textbox", { name: "name (empty: the device's own)" }).fill("tablet");
        await web.page.getByRole("textbox", { name: "name (empty: the device's own)" }).press("Enter");
        await web.page.getByLabel("pairing QR code").waitFor();
        await web.page.getByText(new RegExp(`^http://127\\.0\\.0\\.1:${port ?? 0}/#pair=`)).waitFor();
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.editor === "editor");
        // /panel <row>: on the row
        await field.fill("/panel network.listen");
        await web.submit();
        const listen = panel.getByRole("textbox", { name: "listen" });
        await listen.waitFor();
        assert.equal(await listen.evaluate((node) => node === document.activeElement), true);
        await web.page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await local.request("hub_network_set", { enabled: false });
      },
    },
    {
      name: "the panel's PERMISSIONS: the hub's machine's states as the HUB tab opens; a click asks for one there, the pane said under its row",
      async run({ stand, clients: { web } }) {
        stand.permissions([
          { service: "FullDiskAccess", state: "not-granted" },
          { service: "Camera", state: "granted" },
        ]);
        const field = web.page.getByRole("textbox", { name: "Message" });
        await field.fill("/panel permissions.FullDiskAccess");
        await web.submit();
        const panel = web.page.getByRole("menu", { name: "harness panel" });
        const disk = panel.getByRole("button", { name: "full disk acc…", exact: true });
        await disk.getByText("✗ not granted").waitFor();
        await panel.getByRole("button", { name: "camera", exact: true }).getByText("✓ granted").waitFor();
        await disk.click();
        await panel.getByText("System Settings opened on alice@harness").waitFor();
        await web.page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        stand.permissions(undefined);
      },
    },
    {
      name: "the app's settings: a zone's font, the strips' widths; kept in this client's store at the hub that served it",
      async run({ stand, clients: { web } }) {
        // the web client's store: one per client under the hub's clients/
        const kept = (): Record<string, unknown> => {
          const dir = layoutOf(stand.dataDir).clients;
          const files = existsSync(dir) ? readdirSync(dir).map((client) => join(dir, client, "settings.json")).filter((file) => existsSync(file)) : [];
          return files.length === 1 ? (JSON.parse(readFileSync(files[0] ?? "", "utf8")) as Record<string, unknown>) : {};
        };
        const field = web.page.getByRole("textbox", { name: "Message" });
        await field.fill("/panel font.chat");
        await web.submit();
        // the UI tab's FONTS; unless chosen: Terminus 22 (a wide window)
        const panel = web.page.getByRole("menu", { name: "harness panel" });
        const chat = panel.getByRole("button", { name: "chat font", exact: true });
        await chat.getByText("terminus 22").waitFor();
        await panel.getByRole("button", { name: "panels font", exact: true }).waitFor();
        await chat.click();
        await panel.waitFor({ state: "detached" });
        await web.page.getByRole("button", { name: "iosevka-term", exact: true }).click();
        await web.page.getByRole("button", { name: "16px", exact: true }).click();
        await web.waitForScreen((screen) => screen.editor === "editor");
        assert.deepEqual(kept()["ui.font.chat"], { family: "iosevka-term", size: 16 });
        // the transcript's text takes the new font with the window's next render
        const answer = web.page.getByText("the web answer is seven");
        await until(async () => /^"?Iosevka Term/.test(await answer.evaluate((element) => getComputedStyle(element).fontFamily)), "the transcript in Iosevka Term");

        const edge = web.page.getByRole("slider", { name: "Resize the strip" });
        const box = await edge.boundingBox();
        assert.ok(box !== null);
        const strip = web.page.getByRole("tablist", { name: "sessions" });
        const width = async (): Promise<number> => (await strip.boundingBox())?.width ?? 0;
        const before = await width();
        // the drag's pointer leaves the edge at once (far below it, then right): the width follows it
        // while it moves, and only its end is kept
        await web.page.mouse.move(box.x + box.width / 2, box.y + 200);
        await web.page.mouse.down();
        await web.page.mouse.move(box.x + 40, box.y + 400, { steps: 2 });
        await web.page.mouse.move(box.x + box.width / 2 + 120, box.y + 420, { steps: 4 });
        await until(async () => Math.abs((await width()) - (before + 120)) <= 1, "the strip follows the pointer");
        assert.equal(kept()["ui.panes"], undefined, "nothing kept while dragging");
        await web.page.mouse.up();
        // its width unless dragged: 20 columns of the interface's font (Terminus 22: 264 px)
        await until(() => (kept()["ui.panes"] as { left?: number } | undefined)?.left === 264 + 120, "the strip's width kept");
        // the page opened again: the width kept
        await web.page.reload();
        await web.waitForScreen((screen) => screen.tabs.length > 0);
        await until(async () => Math.abs((await width()) - (before + 120)) <= 1, "the width after a reload");
      },
    },
    {
      name: "/cfg:keys: a key pressed on a row is set at once and kept in this client's store; the action answers to it, a command runs by it; a × removes it",
      async run({ stand, clients: { web } }) {
        const kept = (): Record<string, unknown> => {
          const dir = layoutOf(stand.dataDir).clients;
          const files = existsSync(dir) ? readdirSync(dir).map((client) => join(dir, client, "settings.json")).filter((file) => existsSync(file)) : [];
          return files.length === 1 ? (JSON.parse(readFileSync(files[0] ?? "", "utf8")) as Record<string, unknown>) : {};
        };
        const field = web.page.getByRole("textbox", { name: "Message" });
        await field.fill("/cfg:keys");
        await web.submit();
        await web.waitForScreen((screen) => screen.input === "keys");
        // on New session's slot: Alt+T (the browser keeps Ctrl+T), taken with Ctrl too
        await web.key("alt+t");
        await web.page.getByText("ctrl+t: New session").waitFor();
        await until(() => JSON.stringify(kept()["keys.tabs.new"]) === '["t"]', "the key kept in this client's store");
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.input === "editor");

        // the key acts: a new session's folder
        await web.key("alt+t");
        await web.page.getByRole("list", { name: "new session folder" }).waitFor();
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.input === "editor");

        // a × removes it
        await field.fill("/cfg:keys");
        await web.submit();
        // the pointer on the × selects its chip: the dialog keeps its height, the × stays under it
        await web.page.getByText("reading the session's commands...").waitFor({ state: "detached" });
        await web.page.getByText("press a key with ctrl or alt to add it").waitFor();
        const remove = web.page.getByRole("button", { name: "remove ctrl+t" });
        const before = await remove.boundingBox();
        await remove.hover();
        await web.page.getByText("press a key with ctrl or alt to add it").waitFor({ state: "detached" });
        assert.deepEqual(await remove.boundingBox(), before, "the × stays under the pointer: the dialog keeps its height");
        await remove.click();
        await web.page.getByText("ctrl+t removed from New session").waitFor();
        await until(() => kept()["keys.tabs.new"] === undefined, "the key gone from the store");

        // a key on the session's extension's command runs it without arguments
        await web.page.getByLabel("command /probe-widget").getByRole("button", { name: "add a key" }).click();
        await web.key("alt+y");
        await web.page.getByText("ctrl+y: /probe-widget").waitFor();
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.input === "editor");
        await web.key("alt+y");
        await web.page.getByText("probe widget").first().waitFor();
        await field.fill("/cfg:keys");
        await web.submit();
        await web.page.getByRole("button", { name: "remove Ctrl+Y" }).click();
        await until(() => kept()["keys./probe-widget"] === undefined, "the command's key gone from the store");
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.input === "editor");
      },
    },
    {
      name: "@ completes the session's files in a block above the field; a directory stays open",
      async run({ stand, clients: { web } }) {
        mkdirSync(join(stand.project, "notes"), { recursive: true });
        writeFileSync(join(stand.project, "notes", "plan.md"), "");
        const field = web.page.getByRole("textbox", { name: "Message" });
        await field.fill("see @no");
        const completions = web.page.getByRole("list", { name: "completions" });
        await completions.getByRole("button", { name: "notes/" }).click();
        assert.equal(await field.inputValue(), "see @notes/");
        // Tab asks again in the directory, as the TUI's editor does: its one file goes in at once
        await field.press("Tab");
        await web.page.waitForFunction(() => (document.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement | null)?.value === "see @notes/plan.md ");
        await field.fill("");
      },
    },
    {
      name: "a file the agent shows: its card with open, save and hub path; save brings it to this device, in pieces",
      async run({ stand, clients: { web } }) {
        const report = join(stand.project, "report.pdf");
        const bytes = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(300 * 1024, 0)]);
        writeFileSync(report, bytes);
        stand.script([{ toolCalls: [{ name: "display_file", args: { path: report } }] }, { text: "shown" }]);
        await web.type("show me the report");
        await web.submit();
        const actions = web.page.getByLabel("report.pdf actions");
        await web.see(actions);
        assert.deepEqual(await actions.getByRole("button").allTextContents(), ["open", "save", "hub path"]);
        const [download] = await Promise.all([web.page.waitForEvent("download"), actions.getByRole("button", { name: "save" }).click()]);
        assert.equal(download.suggestedFilename(), "report.pdf");
        assert.deepEqual(readFileSync(await download.path()), bytes);
      },
    },
    {
      name: "a voice message is transcribed on the session's hub into the message",
      async run({ stand, clients: { web } }) {
        const received: string[] = [];
        const server = createServer((request, response) => {
          received.push(String(request.headers.authorization));
          request.resume();
          request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "spoken words" })));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        process.env.HARNESS_TRANSCRIBE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/audio/transcriptions`;
        writeFileSync(join(stand.layout.agent, "auth.json"), JSON.stringify({ scenario: { type: "api_key", key: "scripted" }, openai: { type: "api_key", key: "sk-voice" } }));
        try {
          await web.page.getByRole("button", { name: "Record a voice message" }).click();
          await web.page.getByRole("button", { name: "Stop recording" }).click();
          await watched(
            web.page.waitForFunction(() => (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value.includes("spoken words") === true),
            "the spoken words in the field",
          );
          assert.deepEqual(received, ["Bearer sk-voice"]);
          await web.page.getByRole("textbox", { name: "Message" }).fill("");
        } finally {
          server.close();
          delete process.env.HARNESS_TRANSCRIBE_URL;
        }
      },
    },
    {
      name: "tabs: a second one, reordered by dragging and by Alt+Shift+↑/↓ (every client sees it), closed from the context menu",
      async run({ stand, clients: { web, tui } }) {
        const before = (await web.screen()).tabs.length;
        mkdirSync(join(stand.project, "sub"), { recursive: true });
        await web.page.getByRole("button", { name: "New session" }).first().click();
        // the folder by keys alone: the project is a recent one, → opens it, typing finds sub, Enter starts there
        const folders = web.page.getByRole("list", { name: "new session folder" });
        await folders.waitFor();
        for (const key of "project") {
          await web.page.keyboard.press(key);
        }
        await folders.getByText("filter project▏").waitFor();
        await web.page.keyboard.press("ArrowRight");
        await folders.getByText("sub", { exact: true }).waitFor();
        for (const key of "sub") {
          await web.page.keyboard.press(key);
        }
        await folders.getByText("filter sub▏").waitFor();
        await web.page.keyboard.press("Enter");
        await web.waitForScreen((screen) => screen.tabs.length === before + 1);
        // its first message keeps it among the user's tabs
        stand.script([{ text: "in sub" }]);
        await web.type("hello sub");
        await web.submit();
        await web.see(web.page.getByText("in sub"));
        // the session runs in the chosen folder, among the user's tabs
        await until(async () => tabsOfEntries((await tui.client.homeRequest("workspace_get", {})).entries).some((tab) => tab.cwd === join(stand.project, "sub")), "the session in sub among the user's tabs");
        const titles = (await web.screen()).tabs.map((tab) => tab.title);
        const strip = web.page.getByRole("tablist", { name: "sessions" });
        const rows = strip.getByRole("button").filter({ hasNotText: "+ new" });
        await rows.nth(titles.length - 1).dragTo(rows.nth(0));
        const moved = await web.waitForScreen((screen) => screen.tabs[0]?.title === titles.at(-1));
        assert.equal(moved.tabs.length, titles.length);
        await tui.settle();
        assert.equal(tui.screen().tabs[0]?.title, titles.at(-1), "the order is the user's: the TUI has it too");

        // the active one (the session in sub) moves by its global keys: down a place, then back to the first
        assert.equal(moved.tabs[moved.active]?.title, titles.at(-1));
        await web.page.keyboard.press("Alt+Shift+ArrowDown");
        await web.waitForScreen((screen) => screen.tabs[1]?.title === titles.at(-1));
        await tui.settle();
        assert.equal(tui.screen().tabs[1]?.title, titles.at(-1), "moved by keys for every client");
        await web.page.keyboard.press("Alt+Shift+ArrowUp");
        await web.waitForScreen((screen) => screen.tabs[0]?.title === titles.at(-1));
        // a click on a row opens it
        await rows.nth(1).click();
        await web.waitForScreen((screen) => screen.active === 1);

        // dropped below the list (the empty space under it): a block of its own at the end, for every
        // client; `+ new` stays at the end of the first block, above the separator
        const kinds = (sessions: { kind: string }[]): string => sessions.map((row) => row.kind).join(" ");
        const below = strip.getByLabel("below the sessions");
        assert.equal(titles.length, 2);
        await rows.nth(0).dragTo(below);
        await web.waitForScreen((screen) => kinds(screen.sessions) === "tab new separator tab" && screen.tabs[1]?.title === titles.at(-1));
        await until(() => kinds(tui.screen().sessions) === "tab new separator tab", "the TUI has the new block");
        // dropped onto `+ new`: last in the first block, where a new session goes; its block, emptied, goes
        await rows.nth(1).dragTo(strip.getByRole("button", { name: "New session" }));
        await web.waitForScreen((screen) => kinds(screen.sessions) === "tab tab new" && screen.tabs[1]?.title === titles.at(-1));
        await until(() => kinds(tui.screen().sessions) === "tab tab new", "the TUI has the block gone");
        // below the list again, then onto the separator: first in the block below it; the block above, emptied, goes
        await rows.nth(0).dragTo(below);
        await web.waitForScreen((screen) => kinds(screen.sessions) === "tab new separator tab" && screen.tabs[1]?.title === titles[0]);
        const separator = strip.getByLabel("separator");
        await separator.waitFor();
        // a click on the separator: its name's field in its line; typed and enter: named, for every client
        const separatorName = (sessions: WebScreen["sessions"]): string | undefined => sessions.flatMap((row) => (row.kind === "separator" ? [row.name ?? ""] : []))[0];
        await separator.click();
        await web.waitForScreen((screen) => screen.naming !== undefined);
        await web.page.keyboard.type("later");
        await web.page.keyboard.press("Enter");
        await web.waitForScreen((screen) => screen.naming === undefined && separatorName(screen.sessions) === "later");
        await until(() => tui.screen().sessions.some((row) => row.kind === "separator" && row.name === "later"), "the TUI has the name");
        await strip.getByLabel("separator later").waitFor();
        // esc cancels: the name as it was
        await separator.click();
        await web.waitForScreen((screen) => screen.naming !== undefined);
        await web.page.keyboard.type(" x");
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.naming === undefined);
        assert.equal(separatorName((await web.screen()).sessions), "later");
        // its name emptied and applied: cleared, an ordinary separator between two blocks
        await separator.click();
        await strip.getByLabel("separator name").fill("");
        await web.page.keyboard.press("Enter");
        await web.waitForScreen((screen) => screen.naming === undefined && separatorName(screen.sessions) === "");
        await until(() => tui.screen().sessions.some((row) => row.kind === "separator" && row.name === undefined), "the TUI has the name cleared");
        await rows.nth(0).dragTo(separator);
        await web.waitForScreen((screen) => kinds(screen.sessions) === "tab tab new" && screen.tabs[1]?.title === titles[0]);
        await until(() => kinds(tui.screen().sessions) === "tab tab new", "the TUI has the block gone");

        await rows.nth(0).click({ button: "right" });
        const menu = web.page.getByRole("menu");
        await menu.getByRole("button", { name: "Copy the session id" }).waitFor();
        await menu.getByRole("button", { name: "Close" }).click();
        await web.waitForScreen((screen) => screen.tabs.length === titles.length - 1);
      },
    },
    {
      name: "the harness panel: the TUI's sections; the keyboard comes in on its rows, each tab keeps its row, the tab bar is no row; Space toggles and keeps it open, Esc closes",
      async run({ clients: { web } }) {
        await web.page.keyboard.press("Control+Backslash");
        const panel = web.page.getByRole("menu", { name: "harness panel" });
        await panel.getByText("MODE", { exact: true }).waitFor();
        await panel.getByText("━━○ off").first().waitFor();
        const tab = (name: string) => panel.getByRole("tab", { name, exact: true });
        /** The row the keyboard is on (none: it is elsewhere, on a tab too). */
        const focused = (): Promise<string | undefined> => web.page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-panel-row]")?.dataset.panelRow);
        const focusedOn = async (row: string): Promise<void> => {
          await until(async () => (await focused()) === row, `the keyboard on ${row}`);
        };
        await focusedOn("madness");
        // → shows the tab beside, the keyboard on its row (UI's: where it was left), never on the tabs
        await web.page.keyboard.press("ArrowRight");
        await panel.getByText("THEME", { exact: true }).waitFor();
        await until(async () => (await focused()) !== undefined, "the keyboard on a row of UI");
        const ui = (await focused()) ?? "";
        assert.equal(await tab("UI").evaluate((node) => node === document.activeElement), false, "the tab bar is no row");
        await web.page.keyboard.press("ArrowRight");
        await panel.getByText("NETWORK", { exact: true }).waitFor();
        await until(async () => (await focused()) !== undefined, "the keyboard on a row of HUB");
        assert.equal(await tab("HUB").evaluate((node) => node === document.activeElement), false, "the tab bar is no row");
        // ↓ to a next row that is no field (a field keeps ← and → for its cursor), ← and back →: each tab on its own row
        const inField = (): Promise<boolean> => web.page.evaluate(() => document.activeElement instanceof HTMLInputElement);
        let second = (await focused()) ?? "";
        do {
          const before = second;
          await web.page.keyboard.press("ArrowDown");
          await until(async () => (await focused()) !== before, "the keyboard on the next row");
          second = (await focused()) ?? "";
        } while (await inField());
        await web.page.keyboard.press("ArrowLeft");
        await focusedOn(ui);
        await web.page.keyboard.press("ArrowRight");
        await focusedOn(second);
        // a click shows a tab, on its row
        await tab("UPDATE").click();
        await panel.getByRole("button", { name: "dependencies" }).waitFor();
        await focusedOn("dependencies");
        await tab("HUB").click();
        await focusedOn(second);
        // MAGIC CONTEXT: the historian's row alone (live compaction: no memory, no dreamer)
        await panel.getByText("MAGIC CONTEXT", { exact: true }).waitFor();
        await panel.getByRole("button", { name: "historian" }).waitFor();
        assert.equal(await panel.getByRole("button", { name: "dreamer" }).count(), 0);
        assert.equal(await panel.locator('[data-panel-row="mc.memory"]').count(), 0);
        await web.page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        // its key opens it again in the same place: HUB, its row
        await web.page.keyboard.press("Control+Backslash");
        await panel.getByText("MAGIC CONTEXT", { exact: true }).waitFor();
        await focusedOn(second);
        // ← to UI, ← to SESSION: its row, madness, has the focus
        await web.page.keyboard.press("ArrowLeft");
        await focusedOn(ui);
        await web.page.keyboard.press("ArrowLeft");
        await panel.getByText("MODE", { exact: true }).waitFor();
        await focusedOn("madness");
        const madness = panel.getByRole("button", { name: "madness" });
        await web.page.keyboard.press("Space");
        await madness.getByText("●━━  on").waitFor();
        // three keys before the page draws again: Enter presses the row the arrows came to
        await web.page.evaluate(() => {
          for (const key of ["ArrowDown", "ArrowUp", "Enter"]) {
            document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          }
        });
        await madness.getByText("●━━  on").waitFor({ state: "detached" });
        // SESSION: the name field names the tab as it is typed
        await panel.getByRole("tab", { name: "SESSION" }).waitFor();
        await panel.getByLabel("session name").fill("web-nmed");
        // the cursor moves with the arrows: the letter goes where it stands
        for (let step = 0; step < 3; step += 1) {
          await web.page.keyboard.press("ArrowLeft");
        }
        await web.page.keyboard.type("a");
        await web.page.getByText("web-named").first().waitFor();
        // ↑ leaves the field for the row above
        await web.page.keyboard.press("ArrowUp");
        assert.equal(await panel.getByLabel("session name").evaluate((node) => node === document.activeElement), false);
        await web.page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
      },
    },
    {
      name: "ask_user: the options as rows, a click answers as in pi-ask-user",
      async run({ stand, clients: { web } }) {
        stand.script([
          { toolCalls: [{ name: "ask_user", args: { question: "Which database?", options: [{ title: "PostgreSQL" }, { title: "SQLite" }], allowComment: true } }] },
          { text: "noted from the web" },
        ]);
        await web.type("ask me");
        await web.submit();
        await web.page.getByText("Type something.").waitFor();
        await web.page.getByRole("button", { name: "Add extra context after selection" }).click();
        await web.page.getByRole("button", { name: "SQLite" }).click();
        await web.page.getByRole("textbox", { name: "Comment" }).fill("one file");
        await web.page.getByRole("button", { name: "Submit" }).click();
        await web.see(web.page.getByText("noted from the web"));
        assert.match(JSON.stringify(stand.requests().at(-1)), /User answered: SQLite — one file/);
      },
    },
    {
      name: "a command's view has no chat bottom: no field, no footer; Esc goes back to the session and its field",
      async run({ stand, clients: { web } }) {
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "echo task-view-output", timeout_seconds: 30, expected_seconds: 30 } } }] }, { text: "started" }]);
        await web.type("start it");
        await web.submit();
        await web.waitForScreen((screen) => !screen.working && screen.items.some((item) => item.kind === "task" && item.glyph === "✓"));
        await web.page.getByRole("list", { name: "session items" }).getByRole("button", { name: /echo task-view-output/ }).click();
        // its line, after its time stamp, in the output's own region
        const output = web.page.getByLabel("task output");
        await output.getByText(/task-view-output/).waitFor();
        assert.match((await output.textContent()) ?? "", /\+\d{2}:\d{2}:\d{2}\.\d{3} task-view-output/);
        await web.waitForScreen((screen) => screen.editor === "none" && screen.input === "task");
        assert.equal(await web.page.getByRole("textbox", { name: "Message" }).count(), 0, "no field");
        assert.equal(await web.page.getByText(/you shall not pass/).count(), 0, "no footer");
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.editor === "editor" && screen.input === "editor");
        await web.page.getByRole("textbox", { name: "Message" }).waitFor();
      },
    },
    {
      name: "a command's view shows its output as a terminal's lines would: a progress line written over, no escapes",
      async run({ stand, clients: { web } }) {
        const command = "printf 'fetch 10%%\\rfetch 100%%\\n\\033[33mWARN\\033[0m colored\\n'";
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command, timeout_seconds: 30, expected_seconds: 30 } } }] }, { text: "started" }]);
        await web.type("start the printf");
        await web.submit();
        await web.waitForScreen((screen) => !screen.working && screen.items.some((item) => item.kind === "task" && item.label.startsWith("printf") && item.glyph === "✓"));
        await web.page.getByRole("list", { name: "session items" }).getByRole("button", { name: /printf/ }).click();
        // the output whole, each line after its stamp (a row each): the progress as it ended, no escape
        const output = web.page.getByLabel("task output");
        await output.getByText(/WARN colored/).waitFor();
        const shown = (await output.textContent()) ?? "";
        assert.match(shown, /\+[\d:.]+ fetch 100%\+[\d:.]+ WARN colored/);
        assert.ok(!/fetch 10%[^0]|\u001B/.test(shown), JSON.stringify(shown));
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.editor === "editor");
      },
    },
    {
      name: "a command's view of 200 000 lines: a window of them, opened at the end, its page no taller than a browser scrolls, its start one key away",
      async run({ stand, clients: { web } }) {
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "seq 1 200000", timeout_seconds: 60, expected_seconds: 60 } } }] }, { text: "started" }]);
        await web.type("start the seq");
        await web.submit();
        await web.waitForScreen((screen) => !screen.working && screen.items.some((item) => item.kind === "task" && item.label.startsWith("seq") && item.glyph === "✓"));
        await web.page.getByRole("list", { name: "session items" }).getByRole("button", { name: /seq 1 200000/ }).click();
        const output = web.page.getByLabel("task output");
        await output.getByText("200000", { exact: true }).waitFor();
        const rows = await output.getByText(/^\+\d{2}:\d{2}:\d{2}\.\d{3} $/).count();
        assert.ok(rows > 0 && rows < 2000, `a window of the lines drawn, not all of them: ${rows}`);
        const height = await output.evaluate((node) => node.scrollHeight);
        assert.ok(height > 100_000 && height <= 8_000_000, `the page as tall as the lines, no taller than a browser scrolls: ${height}`);
        await web.page.keyboard.press("Control+Home");
        await output.getByText("1", { exact: true }).waitFor();
        await web.page.keyboard.press("Escape");
        await web.waitForScreen((screen) => screen.editor === "editor");
      },
    },
    {
      name: "the strip's rows are a grid: the glyphs in one column, a label cut before its row's end, the codes clear of the scrollbar's lane",
      async run({ stand, clients: { web } }) {
        const long = `echo ${"a-rather-long-argument ".repeat(6).trim()}`;
        stand.script([
          { toolCalls: [{ name: "task_start", args: { command: { command: long, timeout_seconds: 30, expected_seconds: 30 } } }] },
          { toolCalls: [{ name: "task_start", args: { command: { command: "exit 3", timeout_seconds: 30, expected_seconds: 30 } } }] },
          { text: "both started" },
        ]);
        await web.type("start two tasks");
        await web.submit();
        // the two and the earlier steps' three tasks, all ended
        await web.waitForScreen((screen) => screen.items.filter((item) => item.kind === "task" && item.glyph !== "●").length === 5);
        const rows = await web.page.getByRole("list", { name: "session items" }).evaluate((list) => {
          // the tasks scroll under a fixed `agent`: one column for both, clear of the tasks' lane
          const scroller = list.querySelector("[data-scrollable]") as HTMLElement;
          const lane = (scroller.parentElement?.querySelector("[data-scroll-lane]") as HTMLElement | null)?.getBoundingClientRect().width ?? 8;
          const edge = scroller.getBoundingClientRect().right - lane;
          return [...list.querySelectorAll('[role="button"]')].map((row) => {
            const cells = [...row.children].map((cell) => cell.getBoundingClientRect());
            return { glyph: cells[0]?.left ?? 0, glyphRight: cells[0]?.right ?? 0, label: cells[1]?.left ?? 0, end: Math.max(...cells.map((cell) => cell.right)), edge };
          });
        });
        assert.ok(rows.length >= 3, JSON.stringify(rows));
        const first = rows[0];
        for (const row of rows) {
          assert.equal(row.glyph, first?.glyph, `glyphs in one column: ${JSON.stringify(rows)}`);
          assert.equal(row.label, first?.label, `labels in one column: ${JSON.stringify(rows)}`);
          assert.ok(row.end <= row.edge + 0.5, `the row ends before the lane: ${JSON.stringify(row)}`);
        }
      },
    },
    {
      name: "an answer's Markdown as marked reads it: a table is a grid aligned by its columns; nested lists, struck text",
      async run({ stand, clients: { web } }) {
        stand.script([{ text: ["- outer", "  - inner ~~gone~~", "", "| name | count |", "|:-----|------:|", "| a | 1 |", "| a longer name | 12345 |", "", "after the table"].join("\n") }]);
        await web.type("a table please");
        await web.submit();
        await web.waitForText((text) => text.includes("after the table"));
        const table = web.page.getByRole("table", { name: "table" }).last();
        const cells = await table.evaluate((node) =>
          [...node.querySelectorAll('[role="row"]')].map((row) =>
            [...row.children].map((cell) => {
              const box = cell.getBoundingClientRect();
              return { text: (cell as HTMLElement).innerText, left: box.left, width: box.width, align: getComputedStyle(cell).textAlign };
            }),
          ),
        );
        assert.deepEqual(
          cells.map((row) => row.map((cell) => cell.text)),
          [
            ["name", "count"],
            ["a", "1"],
            ["a longer name", "12345"],
          ],
        );
        for (const row of cells) {
          row.forEach((cell, column) => {
            assert.equal(cell.left, cells[0]?.[column]?.left, `column ${column} starts at one x`);
            assert.equal(cell.width, cells[0]?.[column]?.width, `column ${column} has one width`);
          });
          assert.equal(row[1]?.align, "right", "the count column right-aligned, as its Markdown says");
        }
        // the nested list and the struck text
        // (a decoration is drawn through the text inside it, not inherited as a style: looked for up the tree)
        const struck = await web.page
          .getByText("gone", { exact: true })
          .last()
          .evaluate((node) => {
            for (let at: Element | null = node; at !== null; at = at.parentElement) {
              if (getComputedStyle(at).textDecorationLine.includes("line-through")) {
                return true;
              } else {
                // not this one
              }
            }
            return false;
          });
        assert.ok(struck, "the struck text drawn struck");
      },
    },
    {
      name: "a Mermaid block as a diagram: drawn while the answer streams, its failure's line once it ended; ui.mermaid final and off, ui.mermaid.source",
      async run({ stand, clients: { web } }) {
        // this client's settings at the hub that served it (the app's settings step made its store), the page opened again
        const settle = async (values: Record<string, unknown>): Promise<void> => {
          const dir = layoutOf(stand.dataDir).clients;
          const files = readdirSync(dir).map((client) => join(dir, client, "settings.json")).filter((file) => existsSync(file));
          assert.equal(files.length, 1, "one client's store");
          const file = files[0] ?? "";
          writeFileSync(file, `${JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>), ...values })}\n`);
          await web.page.reload();
          await web.waitForScreen((screen) => screen.tabs.length > 0);
        };
        const diagrams = web.page.getByRole("img", { name: "diagram" });
        const fence = (lines: string[]): string => ["```mermaid", ...lines, "```"].join("\n");

        // streaming (the default): drawn while the answer is written, the code not shown; Copy stays
        stand.script([{ text: `the flow:\n\n${fence(["flowchart TD", "  A[Client] --> B[Hub]"])}\n\nthe flow above`, pause: "flow written" }]);
        await web.type("draw the flow");
        await web.submit();
        await web.waitForText((text) => text.includes("the flow above"));
        await diagrams.last().waitFor();
        assert.equal((await web.screen()).working, true, "drawn while the answer is written");
        assert.equal(await web.page.getByText("A[Client] --> B[Hub]").count(), 0, "the code not shown");
        stand.open("flow written");
        await web.waitForScreen((screen) => !screen.working);
        await diagrams.last().waitFor();
        assert.equal(await web.page.getByText("A[Client] --> B[Hub]").count(), 0, "the code not shown once it ended");

        // a source that does not parse: its code while written, no failure's line; the line once it ended
        const broken = ["flowchart TD", "  A[Cli"];
        await prepare();
        const drawn = svg(broken.join("\n"), "default", { live: false });
        const failure = "failure" in drawn ? drawn.failure : assert.fail("the broken source drew");
        stand.script([{ text: `${fence(broken)}\n\nthe broken one`, pause: "broken written" }]);
        await web.type("draw a broken one");
        await web.submit();
        await web.waitForText((text) => text.includes("the broken one"));
        await web.page.getByText("A[Cli").last().waitFor();
        assert.equal(await web.page.getByText(failure).count(), 0, "no failure's line while written");
        stand.open("broken written");
        await web.waitForScreen((screen) => !screen.working);
        await web.page.getByText(failure).last().waitFor();
        await web.page.getByText("A[Cli").last().waitFor();

        // final: the code while written, the diagram once it ended
        await settle({ "ui.mermaid": "final" });
        stand.script([{ text: `${fence(["flowchart LR", "  X[Final] --> Y[Shown]"])}\n\nthe final one`, pause: "final written" }]);
        await web.type("draw it at the end");
        await web.submit();
        await web.waitForText((text) => text.includes("the final one"));
        await web.page.getByText("X[Final] --> Y[Shown]").waitFor();
        stand.open("final written");
        await web.waitForScreen((screen) => !screen.working);
        await web.page.getByText("X[Final] --> Y[Shown]").waitFor({ state: "detached" });
        await diagrams.last().waitFor();

        // off: code everywhere
        await settle({ "ui.mermaid": "off" });
        await web.page.getByText("X[Final] --> Y[Shown]").waitFor();
        assert.equal(await diagrams.count(), 0, "no diagram drawn");

        // with its source: the code, the diagram under it
        await settle({ "ui.mermaid": "streaming", "ui.mermaid.source": true });
        await diagrams.last().waitFor();
        await web.page.getByText("X[Final] --> Y[Shown]").waitFor();
        await settle({ "ui.mermaid": undefined, "ui.mermaid.source": undefined });
      },
    },
    {
      name: "the TUI and the web show the same tabs, glyphs and items",
      async run({ clients: { web, tui } }) {
        await tui.settle();
        const fromTui = tui.screen();
        // the page may have just loaded (the step before opens it again): its tabs come with the
        // workspace, the shown tab's items once its agent is followed — waited for, then compared
        const same = (screen: WebScreen): boolean =>
          JSON.stringify(screen.tabs.map((tab) => tab.title)) === JSON.stringify(fromTui.tabs.map((tab) => tab.title)) &&
          JSON.stringify(screen.items.map((item) => item.kind)) === JSON.stringify(fromTui.items.map((item) => item.kind));
        const fromWeb = await web.waitForScreen(same);
        assert.deepEqual(
          fromWeb.tabs.map((tab) => tab.title),
          fromTui.tabs.map((tab) => tab.title),
        );
        assert.deepEqual(
          fromWeb.items.map((item) => item.kind),
          fromTui.items.map((item) => item.kind),
        );
      },
    },
    {
      name: "the session's terminal: Ctrl+/ shows it over the main area, keys go to the shell (Ctrl+\\ too), the TUI on the same session sees the same screen",
      async run({ clients: { web, tui } }) {
        process.env.SHELL = "/bin/sh"; // the user's shell is theirs; this step speaks sh
        // from the message field: its keys do not bubble, the workbench takes them on the way down
        await web.page.getByRole("textbox", { name: "Message" }).focus();
        await web.page.keyboard.press("Control+Slash");
        const terminal = web.page.getByLabel("terminal", { exact: true });
        await terminal.waitFor();
        // the panel's key is the shell's while it is shown
        await web.page.keyboard.press("Control+Backslash");
        assert.equal((await web.screen()).overlays.includes("panel"), false);
        await web.page.keyboard.type("echo web-$((3+4))");
        await web.page.keyboard.press("Enter");
        await terminal.getByText(/^web-7\s*$/).waitFor();

        // the TUI shows the same session's terminal: the same screen (its tab is the web's active one)
        const shown = await web.screen();
        const title = shown.tabs[shown.active]?.title;
        const tab = tui.workbench.tabs().find((candidate) => candidate.title === title);
        assert.ok(tab !== undefined, `the TUI has the web's tab ${title}`);
        await tui.workbench.activate(tab.index);
        await tui.press("\x1b/");
        await tui.waitForText((text) => text.includes("╭─ terminal · ") && text.includes("web-7"));
        await tui.press("\x1b/");
        await tui.waitForText((text) => !text.includes("╭─ terminal · "));

        await web.page.keyboard.press("Alt+Slash");
        await terminal.waitFor({ state: "detached" });
      },
    },
    {
      name: "a login step: the options as rows, the link whole, Back one step, typing on a row goes to the field, Enter signs in",
      async run({ stand, clients: { web } }) {
        await web.type("/login");
        await web.submit();
        await web.page.getByRole("textbox", { name: /^Filter Log in on/ }).fill("probe");
        await web.page.getByText("Probe SSO").first().waitFor();
        await web.page.keyboard.press("Enter");
        await web.page.getByText("Choose the probe's login method:").waitFor();
        await web.page.getByRole("button", { name: "Browser" }).click();
        await web.page.getByText(/^https:\/\/sso\.example\/authorize.*state=run\d+$/).waitFor();
        await web.page.getByRole("button", { name: "open in browser" }).waitFor();
        // Back: the method again
        await web.page.getByRole("button", { name: "Back" }).click();
        await web.page.getByText("Choose the probe's login method:").waitFor();
        await web.page.getByRole("button", { name: "Browser" }).click();
        // on a row, typing goes to the field (its prompt comes after the link: the step drawn whole)
        await web.page.getByLabel("login field").waitFor();
        await web.page.getByRole("button", { name: "open in browser" }).focus();
        await web.page.keyboard.type("good");
        assert.equal(await web.page.getByLabel("login field").inputValue(), "good");
        await web.page.keyboard.press("Enter");
        await web.page.getByRole("textbox", { name: "Message" }).waitFor();
        const auth = JSON.parse(readFileSync(join(stand.layout.agent, "auth.json"), "utf8")) as Record<string, { access?: string }>;
        assert.equal(auth["probe-sso"]?.access, "probe-access");
      },
    },
    {
      name: "an extension's component shows as a remote terminal: its size, keys, paste and a click reach it",
      async run({ clients: { web } }) {
        // the TUI window shows the session too, and tells the component its size as well: the page,
        // where the operator opened it, sizes it whatever the order the sizes come in
        await web.type("/probe-component");
        await web.submit();
        const view = web.page.getByLabel("extension component");
        await web.see(view.getByText(/^probe \(\d+x20\): $/));
        await web.page.keyboard.type("xy");
        await view.getByText(/^probe \(\d+x20\): xy$/).waitFor();
        await web.page.evaluate(() => {
          const data = new DataTransfer();
          data.setData("text/plain", "pasted");
          window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data }));
        });
        await view.getByText(/xy\|pasted\|$/).waitFor();
        // the cell under the click: the line "click here" is the third
        await view.getByText("click", { exact: true }).click();
        await web.see(web.page.getByText(/probe result: click \d+,2/).first());
        await view.waitFor({ state: "detached" });
      },
    },
    {
      name: "each tab keeps its message being written; the page opened again has it and its active tab",
      async run({ stand, clients: { web, tui } }) {
        // a second tab to switch to
        stand.script([{ text: "second one" }]);
        await web.page.getByRole("button", { name: "New session" }).first().click();
        await web.page.getByRole("list", { name: "new session folder" }).waitFor();
        for (const key of "project") {
          await web.page.keyboard.press(key);
        }
        await web.page.keyboard.press("Enter");
        await web.type("second");
        await web.submit();
        await web.see(web.page.getByText("second one"));
        const field = web.page.getByRole("textbox", { name: "Message" });
        const tabs = web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasNotText: "+ new" });
        const count = (await web.waitForScreen((screen) => screen.tabs.length >= 2)).tabs.length;

        await web.type("draft of the last");
        await tabs.nth(0).click();
        await web.waitForScreen((screen) => screen.active === 0);
        assert.equal(await field.inputValue(), "");
        await web.type("draft of the first");
        await tabs.nth(count - 1).click();
        await web.waitForScreen((screen) => screen.active === count - 1);
        assert.equal(await field.inputValue(), "draft of the last");
        await tabs.nth(0).click();
        await web.waitForScreen((screen) => screen.active === 0);
        assert.equal(await field.inputValue(), "draft of the first");

        // kept at the hub (the drafts go there a moment after typing); the page opened again
        await until(async () => {
          const drafts = tabsOfEntries((await tui.client.homeRequest("workspace_get", {})).entries).map((tab) => tab.draft?.text);
          return drafts.includes("draft of the first") && drafts.includes("draft of the last");
        }, "both drafts kept at the hub");
        await web.page.reload();
        await web.waitForScreen((screen) => screen.tabs.length === count && screen.active === 0);
        await web.page.waitForFunction(() => (document.querySelector('[aria-label="Message"]') as HTMLTextAreaElement | null)?.value === "draft of the first");
      },
    },
    {
      name: "the app's log reaches its hub (with the device's own copy in IndexedDB)",
      async run({ stand, clients: { web } }) {
        // its requests and its actions
        await until(() => {
          const records = readLogs(stand.layout.log, { sources: ["app"] });
          return records.some((record) => record.event === "res" && typeof record.req === "string") && records.some((record) => record.event === "action");
        }, "the app's log at the hub");
        const kept = await web.page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const open = indexedDB.open("harness-log");
              open.onsuccess = () => {
                const count = open.result.transaction("records").objectStore("records").count();
                count.onsuccess = () => resolve(count.result);
              };
              open.onerror = () => resolve(-1);
            }),
        );
        assert.ok(kept > 0, `the device keeps its own: ${kept}`);
      },
    },
  ],
});

if (unavailable !== undefined) {
  test("web app", { skip: unavailable }, () => undefined);
} else {
  runScenario(scenario);
}
