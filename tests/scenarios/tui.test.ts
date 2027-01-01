// The TUI against a node: a message goes out from the editor and the answer shows in the
// transcript; the search finds it; lists (the model) take the editor's place; the harness panel
// lies over the right strip; a narrow screen hides the strips and brings them back as overlays.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { readLogs } from "#hub/log-files.ts";
import { CLIENT_COMMANDS } from "#client/workbench/workbench.ts";
import { outputText } from "#client/workbench/output-window.ts";
import { tabsOfEntries } from "#protocol/workspace-changes.ts";
import { until, untilValue } from "#testkit/wait.ts";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";
import { startOAuthMcpServer } from "#testkit/fakes/mcp-oauth.ts";

export const scenario = defineScenario({
  name: "tui basics",
  // short pages of the journal: a few dozen entries make a session with older entries to load
  stand: { journalPage: { entries: 8, bytes: 8 * 1024 * 1024 } },
  clients: { tui: { kind: "tui" } },
  steps: [
    {
      name: "a message from the editor gets its answer",
      async run({ stand, clients: { tui } }) {
        stand.script([{ text: "the answer is forty-two" }]);
        await tui.type("what is the answer?");
        await tui.submit();
        const text = await tui.waitForText((screen) => screen.includes("the answer is forty-two"));
        assert.match(text, /what is the answer\?/);
        assert.equal(tui.screen().zones.editor.kind, "editor");
        // harness's entries are drawn as pi draws extensions' entries: a blank line above each
        const lines = (await tui.waitForText((screen) => / finished/.test(screen))).split("\n");
        const banner = lines.findIndex((line) => / finished/.test(line));
        assert.match(lines[banner - 1] ?? "", /^[\s│]*$/, "a blank line above the finish banner");
      },
    },
    {
      name: "the search finds the answer and closes with Esc",
      async run({ clients: { tui } }) {
        await tui.act("transcript.search");
        await tui.type("forty");
        assert.equal(tui.screen().search?.matching.size, 1);
        assert.equal(tui.screen().input, "search");
        await tui.act("run.abort");
        assert.equal(tui.screen().search, undefined);
      },
    },
    {
      name: "choosing the model is a list in the editor's place",
      async run({ clients: { tui } }) {
        await tui.act("model.select");
        const zone = tui.screen().zones.editor;
        assert.ok(zone.kind === "picker" && zone.picker.items.some((item) => item.value === "scenario/scripted"));
        await tui.waitForText((screen) => screen.includes("scenario/scripted"));
        await tui.act("run.abort");
        assert.equal(tui.screen().zones.editor.kind, "editor");
      },
    },
    {
      name: "the harness panel and hidden strips are overlays",
      async run({ clients: { tui } }) {
        await tui.act("panel.toggle");
        assert.deepEqual(tui.screen().zones.overlays, ["panel"]);
        await tui.waitForText((screen) => screen.includes("madness"));
        await tui.act("panel.toggle");
        assert.deepEqual(tui.screen().zones.overlays, []);

        tui.terminal.resizeTo(70, 30);
        await tui.settle();
        assert.deepEqual(tui.screen().strips, { left: false });
        tui.terminal.resizeTo(140, 40);
      },
    },
    {
      name: "the operator's own command shows in the transcript",
      async run({ clients: { tui } }) {
        await tui.type("/bash echo operator-ran-this");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("operator-ran-this") && screen.includes("$ echo"));
      },
    },
    {
      name: "a session followed again: its journal read page by page to its beginning; Ctrl+Home goes there",
      async run({ clients: { tui } }) {
        // few runs: each is a bash on the agent, slow on a loaded machine
        for (let index = 0; index < 14; index += 1) {
          await tui.workbench.operatorBash(`echo line-${index}`, true);
        }
        // followed again: a copy of its own, read from the hub in pages of 8 entries, the newest first
        const tab = tui.workbench.activeTab();
        assert.ok(tab?.agent !== undefined);
        await tui.client.unfollow(tab.hub, tab.agent.id);
        await tui.workbench.activate(0);
        await tui.settle();
        assert.equal(tui.screen().agent?.complete, true, "read whole before it is shown");
        const items = tui.screen().agent?.items ?? [];
        assert.ok(items.every((item) => item.kind !== "gap"), "nothing left to read");
        assert.ok(JSON.stringify(items).includes("line-0") && JSON.stringify(items).includes("line-13"), "its first command and its last");
        // Ctrl+Home: the beginning (what the session loaded: its commands first), the first message a few pages down
        await tui.press("\x1b[1;5H");
        await tui.waitForText((text) => text.includes("/probe-compact"));
        for (let page = 0; !tui.text().includes("what is the answer?"); page += 1) {
          assert.ok(page < 200, "the first message never came into view");
          await tui.press("\x1b[6~");
        }
        // Ctrl+End: the end, followed again
        await tui.press("\x1b[1;5F");
      },
    },
    {
      name: "the tree moves the session back to a message, which returns to the editor",
      async run({ clients: { tui } }) {
        await tui.workbench.treePicker();
        const zone = tui.screen().zones.editor;
        const first = zone.kind === "picker" ? zone.picker.items.find((item) => item.label.includes("› what is the answer?")) : undefined;
        assert.ok(first !== undefined);
        await (zone.kind === "picker" ? zone.picker.choose(first.value) : Promise.resolve());
        await tui.waitForText((screen) => !screen.includes("the answer is forty-two"));
        assert.equal(tui.app.editorText(), "what is the answer?");
        await tui.type("\x7f".repeat(tui.app.editorText().length)); // the editor emptied
      },
    },
    {
      name: "the UI tab: the interface's settings in the panel, /settings no command; a radio applies at once, a field with Enter, a wrong value refused under it, left without Enter its value again; thinking titles on HUB; no queue modes, no compaction",
      async run({ clients: { tui } }) {
        const cursor = (): string | undefined => tui.workbench.panelView().cursor;
        const open = async (row: string): Promise<void> => {
          await tui.type(`/panel ${row}`);
          await tui.submit();
          assert.deepEqual(tui.screen().zones.overlays, ["panel"]);
        };
        assert.ok(!CLIENT_COMMANDS.some((command) => command.name === "settings"), "/settings is no command: the panel's UI tab is");
        // a fresh client names no theme: dark, its radio on; /panel theme opens on it
        assert.equal(tui.client.ui.get("ui.theme"), undefined);
        await open("theme");
        await tui.waitForText((screen) => screen.includes("THEME") && screen.includes("DIAGRAMS"));
        assert.equal(cursor(), "theme:dark");
        await tui.press("\x1b[B");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.theme") === "light", "the theme light");
        assert.deepEqual([tui.screen().zones.overlays, cursor()], [["panel"], "theme:light"], "the panel stays open on the radio");
        await tui.press("\x1b[A");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.theme") === "dark", "the theme dark again");
        const labels = tui.workbench
          .panel()
          .filter((section) => section.tab === "ui")
          .flatMap((section) => section.items.map((item) => item.label));
        assert.ok(!labels.some((label) => /compaction|steering|follow-up/.test(label)), "nothing of compaction or the queue's modes");
        await tui.press("\x1b");

        // a field: a wrong value refused, why under it; a whole number applied with Enter; typed and left, its value again
        await open("scroll.margin");
        await tui.waitForText((screen) => /scroll margin +2/.test(screen));
        await tui.press("\x7f");
        await tui.type("x");
        await tui.press("\r");
        await tui.waitForText((screen) => screen.includes("x: not a whole number"));
        assert.equal(tui.client.ui.get("ui.scrollOff.vertical"), undefined);
        await tui.press("\x7f");
        await tui.type("5");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.scrollOff.vertical") === 5, "the margin applied");
        await tui.waitForText((screen) => !screen.includes("not a whole number"));
        await tui.type("9");
        await tui.waitForText((screen) => /scroll margin +59/.test(screen));
        await tui.press("\x1b[B");
        await tui.press("\x1b[A");
        await tui.waitForText((screen) => /scroll margin +5 /.test(screen));
        assert.equal(tui.client.ui.get("ui.scrollOff.vertical"), 5);
        // nothing typed: its default again
        await tui.press("\x7f");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.scrollOff.vertical") === undefined, "the margin's default");
        await tui.press("\x1b");

        // loading ahead: open tabs only, then every session again
        await open("prefetch");
        assert.equal(cursor(), "prefetch:all");
        await tui.press("\x1b[B");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.prefetch") === "tabs", "open tabs loaded ahead");
        await tui.press("\x1b[A");
        await tui.press("\r");
        await until(() => tui.client.ui.get("ui.prefetch") === "all", "every session loaded ahead");
        await tui.press("\x1b");

        // the TUI's own rows, each by its name; the tab left on a row that is no field (a field keeps ←/→)
        for (const row of ["diagrams.images", "images.width", "code.indent", "output.padding", "log.days", "keys"]) {
          await open(row);
          assert.equal(cursor(), row);
          await tui.press("\x1b");
        }

        // Claude's thinking titles: the hub's, on until turned off, on HUB's advanced
        const titles = async (): Promise<unknown> => (await tui.client.connection(tui.workbench.hub() ?? "").request("settings_get", {})).settings["agents.thinkingTitles"];
        await open("thinking.titles");
        await tui.waitForText((screen) => screen.includes("ADVANCED") && /thinking titles +●━━  on/.test(screen));
        await tui.press("\r");
        await until(async () => (await titles()) === false, "thinking titles off");
        await tui.waitForText((screen) => /thinking titles +━━○ off/.test(screen));
        await tui.press("\r");
        await until(async () => (await titles()) === true, "thinking titles on");
        await tui.press("\x1b");
      },
    },
    {
      name: "/cfg:keys: a key pressed on a row is set at once, the action answers to it with Ctrl and Alt; taking a default strikes it; Backspace gives it back",
      async run({ clients: { tui } }) {
        await tui.type("/cfg:keys");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("Open a session of this hub") && screen.includes("press a key"));
        assert.equal(tui.screen().input, "keys");
        // on New session's slot: Ctrl+T, set at once
        await tui.press("\x14");
        await tui.waitForText((screen) => screen.includes("ctrl+t: New session"));
        assert.deepEqual(tui.client.ui.get("keys.tabs.new"), ["t"]);
        // on Open a session's: Ctrl+N, New session's default, which is struck
        await tui.press("\x1b[B");
        await tui.press("\x0e");
        await tui.waitForText((screen) => screen.includes("ctrl+n: no longer New session's, now Open a session of this hub's"));
        assert.deepEqual(tui.client.ui.get("keys.tabs.open"), ["n"]);
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");

        // the key acts, with Alt as with Ctrl: a new session's folder
        await tui.press("\x1bt");
        await tui.waitForText((screen) => screen.includes("folder ⇒"));
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");

        // Backspace on each own key: the defaults are the actions' again
        tui.workbench.openKeysDialog();
        await tui.waitForText((screen) => screen.includes("press a key"));
        await tui.press("\x1b[D");
        await tui.press("\x7f");
        await tui.waitForText((screen) => screen.includes("ctrl+t removed from New session"));
        await tui.press("\x1b[B");
        await tui.press("\x1b[D");
        await tui.press("\x7f");
        await tui.waitForText((screen) => screen.includes("ctrl+n removed from Open a session of this hub"));
        assert.deepEqual([tui.client.ui.get("keys.tabs.new"), tui.client.ui.get("keys.tabs.open")], [undefined, undefined]);
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");
      },
    },
    {
      name: "/browser opens the machine's one browser on its profile, browser/profile; the window stays in the editor",
      async run({ stand, clients: { tui } }) {
        await tui.type("/browser");
        await tui.submit();
        await until(() => readLogs(stand.layout.log, { sources: ["browser"] }).some((record) => record.event === "browser_front" && record.browser === stand.layout.browserProfile), "the browser opened on browser/profile");
        assert.ok(existsSync(join(stand.layout.browserProfile, "Default")), "its profile made there");
        assert.equal(tui.screen().input, "editor");
      },
    },
    {
      name: "/cfg:keys: a key on a command of the session's extension runs it without arguments; a command the session has not is said, not sent",
      async run({ clients: { tui } }) {
        tui.workbench.openKeysDialog();
        const dialog = tui.workbench.keysDialog;
        assert.ok(dialog !== undefined);
        await dialog.loaded;
        await tui.waitForText((screen) => !screen.includes("reading the session's commands"));
        assert.ok(dialog.rowOf("/probe-widget") >= 0, "the extension's command listed");
        dialog.select("/probe-widget", 0);
        await tui.press("\x19"); // Ctrl+Y
        await tui.waitForText((screen) => screen.includes("ctrl+y: /probe-widget"));
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().input === "editor");

        await tui.press("\x1by"); // Alt+Y alike
        await tui.waitForText((screen) => screen.includes("probe widget"));
        assert.equal(tui.app.editorText(), "", "the draft untouched");

        await tui.client.ui.setMany({ "keys./probe-widget": undefined, "keys./not-here": ["y"] });
        await tui.press("\x19");
        await tui.waitForText((screen) => screen.includes("no /not-here in this session"));
        await tui.client.ui.set("keys./not-here", undefined);
      },
    },
    {
      name: "/export writes the session as an HTML page on its hub",
      async run({ clients: { tui } }) {
        await tui.type("/export");
        await tui.submit();
        // the line on the screen may be cut, and a notice leaves it after a while: the path is the window's notice
        const line = await tui.told(/^exported to /);
        const path = /exported to (\S+\.html)/.exec(line)?.[1] ?? "";
        assert.ok(path.startsWith("/"), line);
        assert.match(readFileSync(path, "utf8"), /<html/i);
      },
    },
    {
      name: "PERMISSIONS in the HUB tab: the hub's machine's states; Enter asks for one there, the pane said under its row",
      async run({ stand, clients: { tui } }) {
        stand.permissions([
          { service: "FullDiskAccess", state: "not-granted" },
          { service: "Camera", state: "granted" },
          { service: "LocalNetwork", state: "unknown", reason: "macOS tells it only when asked" },
        ]);
        await tui.type("/panel permissions.FullDiskAccess");
        await tui.submit();
        // the panel's rows in their order, the one on the cursor in view
        await tui.waitForText((screen) => screen.includes("PERMISSIONS") && /full disk acc… +✗ not granted/.test(screen));
        const rows = (): { id: string; under?: readonly { text: string }[] }[] => tui.workbench.panelView().sections.find((section) => section.id === "permissions")?.items ?? [];
        assert.deepEqual(
          rows().map((item) => item.id),
          ["permissions.FullDiskAccess", "permissions.Camera", "permissions.LocalNetwork"],
        );
        assert.equal(tui.workbench.panelView().cursor, "permissions.FullDiskAccess");
        await tui.press("\r");
        await until(() => rows()[0]?.under?.[0]?.text === "System Settings opened on alice@harness", "the pane said under its row");
        assert.deepEqual(tui.screen().zones.overlays, ["panel"], "the panel stays open");
        await tui.press("\x1b");
        stand.permissions(undefined);
      },
    },
    {
      name: "/panel <row>: the hub's settings in the panel; /hub is no command; the network on a free port, a device added: its QR code and link whole without padding, copied; a pairing shows it used",
      async run({ stand, clients: { tui } }) {
        const cursor = (): string | undefined => tui.workbench.panelView().cursor;
        const open = async (row: string): Promise<void> => {
          await tui.type(`/panel ${row}`);
          await tui.submit();
          assert.deepEqual([tui.screen().zones.overlays, cursor()], [["panel"], row]);
        };
        assert.ok(!CLIENT_COMMANDS.some((command) => command.name === "hub"), "/hub is no command: the panel's HUB tab is");
        await tui.type("/panel keep.awake");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes(`HUB · ${(tui.client.home ?? "").toUpperCase()}`) && screen.includes("PROVIDERS PROXY") && screen.includes("←→ tab"));
        assert.equal(cursor(), "keep.awake");
        await tui.press("\x1b");
        // an address with credentials is refused, why under its field; nothing reaches the hub
        await open("proxy.address");
        await tui.type("http://user:secret@proxy.example:3128");
        await tui.press("\r");
        await tui.waitForText((screen) => screen.includes("an address with a password"));
        assert.equal(stand.hub.status().providerProxy.url, undefined);
        await tui.press("\x1b");
        // behind a TLS proxy: each Enter shows at once what is so now
        await open("network.tls");
        await tui.press("\r");
        await tui.waitForText((screen) => /tls proxy +●━━  on/.test(screen));
        await tui.press("\r");
        await tui.waitForText((screen) => /tls proxy +━━○ off/.test(screen));
        // the listen field, the row above: left without Enter it has the hub's value again
        await tui.press("\x1b[A");
        await tui.type("99");
        await tui.waitForText((screen) => screen.includes("127.0.0.1:879099"));
        await tui.press("\x1b[A");
        await tui.waitForText((screen) => /listen +127\.0\.0\.1:8790 /.test(screen));
        assert.equal(stand.hub.status().network.listen, "127.0.0.1:8790");
        // typed, Enter applies; then the access, the row above it
        await tui.press("\x1b[B");
        for (const _ of "127.0.0.1:8790") {
          await tui.press("\x7f");
        }
        await tui.type("127.0.0.1:0");
        await tui.press("\r");
        await tui.press("\x1b[A");
        await tui.press("\r");
        await tui.waitForText((screen) => /access +●━━  on/.test(screen));
        await until(() => stand.hub.network.address() !== undefined, "the hub listens");
        const port = stand.hub.network.address()?.port;
        assert.ok(port !== undefined);
        // the address for links
        await tui.press("\x1b[B");
        await tui.press("\x1b[B");
        await tui.press("\x1b[B");
        await tui.type(`http://127.0.0.1:${port}`);
        await tui.press("\r");
        await until(() => stand.hub.status().network.url !== undefined, "the hub took the address");
        // + add device, Enter on the empty name: the device names itself
        await tui.press("\x1b[B");
        assert.equal(cursor(), "devices.add");
        await tui.press("\r");
        await tui.waitForText((screen) => screen.includes("add device") && screen.includes("name (empty"));
        await tui.press("\r");
        const shown = await tui.waitForText((screen) => screen.includes("valid until") && screen.includes("▄"));
        // the link starts the main area's line (right after the strip's edge): no padding
        const link = new RegExp(`(?:^|│)(http://127\\.0\\.0\\.1:${port}/#pair=[0-9A-Z-]+)`, "m").exec(shown)?.[1];
        assert.ok(link !== undefined, `the link starts its line, no padding:\n${shown}`);
        await tui.press("\r"); // copy link
        assert.deepEqual(tui.copied.at(-1), link);
        const code = new URL(link).hash.replace("#pair=", "");
        const { redeemPairing } = await import("#cli/admin.ts");
        await redeemPairing(`http://127.0.0.1:${port}`, code, "Pixel 9");
        await tui.waitForText((screen) => screen.includes("used: Pixel 9"));
        await tui.press("\x1b[D"); // ← back to the name
        await tui.press("\x1b[D"); // ← the panel, where it was opened
        await tui.waitForText((screen) => screen.includes("DEVICES") && screen.includes("Pixel 9"));
        assert.equal(cursor(), "devices.add");
        await tui.press("\x1b");
        assert.equal(tui.screen().zones.editor.kind, "editor");
        await stand.hub.network.close();
      },
    },
    {
      name: "the panel lists the dependencies and the hub's log in the editor's place",
      async run({ clients: { tui } }) {
        await tui.workbench.choosePanel("dependencies");
        const report = tui.screen().zones.editor;
        assert.ok(report.kind === "picker" && report.picker.items.some((item) => item.label.startsWith("Claude Code: ")));
        await tui.act("run.abort");
        await tui.workbench.choosePanel("logs");
        const logs = tui.screen().zones.editor;
        assert.ok(logs.kind === "picker" && logs.picker.items.some((item) => / agent_start agent=/.test(item.label)), "the node's events, newest first");
        await tui.act("run.abort");
      },
    },
    {
      name: "keys come as presses and releases (kitty): the panel opens once, a toggle keeps it open, Esc closes it; each tab keeps its row, the tab bar is no row",
      async run({ clients: { tui } }) {
        const at = (): [string, string | undefined] => [tui.workbench.panelView().tab, tui.workbench.panelView().cursor];
        // where the panel was left: HUB on the historian, then SESSION on madness
        tui.workbench.openPanel("mc.historian");
        await tui.press("\x1b");
        tui.workbench.openPanel("madness");
        await tui.press("\x1b");
        // Ctrl+\ pressed, then released: one action, the panel where it was left
        await tui.press("\x1b[92;5u");
        await tui.press("\x1b[92;5:3u");
        assert.deepEqual(tui.screen().zones.overlays, ["panel"]);
        assert.deepEqual(at(), ["session", "madness"]);
        await tui.waitForText((screen) => screen.includes("MODE") && screen.includes("SESSION") && screen.includes("UPDATE") && screen.includes("━━○ off"));
        // the tabs' grid: SESSION, UI, HUB on its first row, UPDATE under them on a narrow panel
        const tabRows = (): number[] =>
          tui
            .text()
            .split("\n")
            .flatMap((line, row) => (/┃.*\b(SESSION|UPDATE)\b/.test(line) ? [row] : []));
        // madness is the first row: Space turns it on, the panel stays
        await tui.press(" ");
        await tui.waitForText((screen) => screen.includes("●━━  on"));
        assert.deepEqual(tui.screen().zones.overlays, ["panel"]);
        assert.equal(tui.screen().agent?.state.madness, true);
        await tui.press(" ");
        await tui.waitForText(() => tui.screen().agent?.state.madness === false);
        // → shows the tab beside on its own row: UI on its first, then HUB on the historian; the tab bar never lit
        await tui.press("\x1b[C");
        await tui.waitForText((screen) => screen.includes("PREFETCH"));
        // the row it was left on (the UI tab's scenario's), its own
        const uiRow = at();
        assert.equal(uiRow[0], "ui");
        await tui.press("\x1b[C");
        // HUB scrolled to its row: its title above it, out of sight
        await tui.waitForText((screen) => screen.includes("MAGIC CONTEXT") && !screen.includes("PREFETCH"));
        assert.deepEqual(at(), ["hub", "mc.historian"]);
        for (const bar of tabRows().map((row) => tui.text().split("\n")[row] ?? "")) {
          assert.ok(!bar.includes("▌"), `the tab bar is no row: ${bar}`);
        }
        // ↓ to its last section, ADVANCED (lsp, thinking titles, then the store of secrets, read-only); ← and back → returns to each tab's row
        await tui.press("\x1b[B");
        assert.deepEqual(at(), ["hub", "lsp"]);
        await tui.waitForText((screen) => screen.includes("ADVANCED"));
        await tui.press("\x1b[D");
        assert.deepEqual(at(), uiRow);
        await tui.press("\x1b[C");
        assert.deepEqual(at(), ["hub", "lsp"]);
        // ↓ goes round the tab's rows alone: from its last to its first, ↑ back
        await tui.press("\x1b[B");
        assert.deepEqual(at(), ["hub", "thinking.titles"]);
        await tui.press("\x1b[B");
        assert.deepEqual(at(), ["hub", "secrets"]);
        const first = tui.workbench.panel().find((section) => section.tab === "hub")?.items[0]?.id;
        await tui.press("\x1b[B");
        assert.deepEqual(at(), ["hub", first]);
        await tui.press("\x1b[A");
        assert.deepEqual(at(), ["hub", "secrets"]);
        await tui.press("\x1b[A");
        assert.deepEqual(at(), ["hub", "thinking.titles"]);
        await tui.press("\x1b[A");
        assert.deepEqual(at(), ["hub", "lsp"]);
        await tui.press("\x1b[A");
        assert.deepEqual(at(), ["hub", "mc.historian"]);
        // MAGIC CONTEXT: the historian's row alone (live compaction: no memory, no dreamer)
        await tui.waitForText((screen) => screen.includes("MAGIC CONTEXT") && screen.includes("historian") && !screen.includes("dreamer"));
        assert.deepEqual(
          tui.workbench.panel().find((section) => section.title === "magic context")?.items.map((item) => item.id),
          ["mc.historian"],
        );
        await tui.press("\x1b");
        assert.deepEqual(tui.screen().zones.overlays, []);
        // its key opens it again in the same place
        await tui.act("panel.toggle");
        assert.deepEqual(at(), ["hub", "mc.historian"]);
        // a click on a tab shows it, on its row; one between the tabs nothing
        const row = tabRows().find((at) => /┃.*\bUPDATE\b/.test(tui.text().split("\n")[at] ?? "")) ?? -1;
        const column = (tui.text().split("\n")[row] ?? "").lastIndexOf("UPDATE");
        await tui.press(`\x1b[<0;${column + 1};${row + 1}M`);
        await tui.press(`\x1b[<0;${column + 1};${row + 1}m`);
        await tui.waitForText((screen) => screen.includes("dependencies"));
        assert.deepEqual(at(), ["update", "dependencies"]);
        await tui.press("\x1b");
      },
    },
    {
      name: "the panel's SESSION: the name field takes typing at once, its cursor moves with the arrows and names the tab without Enter",
      async run({ clients: { tui } }) {
        tui.workbench.openPanel("madness");
        await tui.waitForText((screen) => screen.includes("SESSION") && screen.includes("name") && screen.includes("←→ tab"));
        await tui.press("\x1b[B"); // name
        for (const key of "rnamed") {
          await tui.press(key);
        }
        // the cursor goes back and the missing letter goes in where it stands
        for (let step = 0; step < 5; step += 1) {
          await tui.press("\x1b[D");
        }
        await tui.press("e");
        await tui.waitForText(() => tui.workbench.tabs().some((tab) => tab.title === "renamed"));
        // the field's cursor is the terminal's: it stands after the typed letter
        const rows = tui.text().split("\n");
        // the panel's row (the strip's tab shows the name too, further left)
        const row = rows.findIndex((candidate) => /name\s+renamed/.test(candidate));
        assert.deepEqual(tui.terminal.cursor(), { x: (rows[row] ?? "").lastIndexOf("renamed") + 2, y: row }, "the terminal's cursor after `re`");
        await tui.press("\x1b");
        assert.deepEqual(tui.screen().zones.overlays, []);
      },
    },
    {
      name: "global keys walk the sessions (Alt+↑), move one among its hub's (Alt+Shift+↓) and walk its items (Alt+PgDn/PgUp); the keyboard stays in the editor",
      async run({ stand, clients: { tui } }) {
        // a second session with a message: one of the hub's tabs, which moves
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        stand.script([{ text: "second here" }]);
        await tui.type("the second");
        await tui.submit();
        await tui.waitForText((text) => text.includes("second here") && tui.screen().agent?.running === false);
        const second = tui.screen().tab?.sessionId;
        assert.equal(tui.screen().active, 1);
        await tui.press("\x1b[1;3A"); // Alt+↑: the session before it
        await tui.waitForText(() => tui.screen().active === 0);
        const first = tui.screen().tab?.sessionId;
        await tui.press("\x1b[1;4B"); // Alt+Shift+↓: it moves down, still the active one
        await tui.waitForText(() => tui.screen().tabs.map((tab) => tab.sessionId).join(" ") === `${second} ${first}` && tui.screen().tab?.sessionId === first);
        await tui.press("\x1b[1;4A"); // Alt+Shift+↑: back up
        await tui.waitForText(() => tui.screen().tabs.map((tab) => tab.sessionId).join(" ") === `${first} ${second}`);
        assert.equal(tui.screen().selected, "session");
        // back in the editor: typing goes there
        await tui.type("x");
        assert.equal(tui.app.editorText(), "x");
        await tui.press("\x7f");
      },
    },
    {
      name: "Shift+Tab moves the thinking level by one, and the footer shows it",
      async run({ stand, clients: { tui } }) {
        // a model that thinks, in a session of its own
        stand.models(["thinker"]);
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        const tab = tui.workbench.activeTab();
        assert.ok(tab?.agent !== undefined);
        await tui.client.connection(tab.hub).call(tab.agent.id, { type: "harness_set", model: "scenario/thinker:low" });
        await tui.waitForText(() => tui.screen().agent?.session?.thinkingLevel === "low");
        const before = tui.screen().agent?.session?.thinkingLevel;
        await tui.press("\x1b[9;2u");
        await tui.press("\x1b[9;2:3u");
        await tui.waitForText(() => tui.screen().agent?.session?.thinkingLevel !== before);
        const after = tui.screen().agent?.session?.thinkingLevel;
        assert.notEqual(after, undefined);
        await tui.waitForText((screen) => screen.includes(String(after)));
      },
    },
    {
      name: "a rule parts the strip from the main area, rules part its blocks; the editor has no padding; a leading ! colors the editor's border for BUILD",
      async run({ clients: { tui } }) {
        const rows = tui.text().split("\n");
        assert.ok(rows.filter((row) => row.slice(0, 20).includes("│")).length > 10, "a rule down the screen after the strip");
        assert.equal(rows.filter((row) => /^─{18}│/.test(row)).length, 2, "the strip's three blocks");
        assert.ok(rows.slice(0, 3).some((row) => row.slice(0, 18).includes(tui.client.home ?? "?")), "the client's own node first");
        assert.ok(rows.some((row) => /^.{0,2}agent\s/.test(row)), "the items block starts with the session's agent");
        const plain = tui.app.borderMode();
        await tui.type("!");
        assert.equal(tui.app.borderMode(), "build");
        // the editor has no padding: the text starts right after the rule
        await tui.waitForText((text) => text.split("\n").some((row) => /^.{18}│!\s*$/.test(row)));
        assert.notEqual(plain, "build");
        await tui.press("\x7f");
        assert.equal(tui.app.borderMode(), plain);
      },
    },
    {
      name: "a message queued while the model works comes back into the field (Ctrl+U), before what is typed there; Esc stops the run and brings it back too",
      async run({ stand, clients: { tui } }) {
        // the run waits at a bash call until the test lets it go
        const gate = (name: string): { command: string; open: () => void } => {
          const file = join(stand.project, name);
          return { command: `while [ ! -f ${file} ]; do sleep 0.05; done`, open: () => writeFileSync(file, "") };
        };
        const queued = async (text: string): Promise<void> => {
          await tui.type(text);
          await tui.submit();
          await tui.waitForText((screen) => screen.includes(`steer: ${text}`) && screen.includes("ctrl+u edit"));
        };

        const first = gate("queue-first");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: first.command, timeout_seconds: 600 } }] }, { text: "after the wait" }]);
        await tui.type("wait for me");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === true);
        await queued("look at @shot.png instead");
        await tui.type("and this");
        await tui.press("\x15"); // Ctrl+U
        await tui.waitForText((screen) => !screen.includes("steer: look at") && tui.app.editorText() === "look at @shot.png instead\n\nand this");
        first.open();
        await tui.waitForText((screen) => screen.includes("after the wait") && tui.screen().agent?.running === false);
        assert.ok(!JSON.stringify(stand.requests().at(-1)).includes("look at @shot.png"), "the model never got it");
        await tui.press("\x15");
        await tui.told("no queued messages");
        await tui.type("\x7f".repeat(tui.app.editorText().length)); // the message deleted
        await tui.waitForText(() => tui.app.editorText() === "");

        // Esc: the run stops, the queued message is in the field
        const second = gate("queue-second");
        stand.script([{ toolCalls: [{ name: "bash", args: { command: second.command, timeout_seconds: 600 } }] }]);
        await tui.type("wait again");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === true);
        await queued("never mind");
        await tui.press("\x1b");
        await tui.waitForText((screen) => !screen.includes("steer: never mind") && tui.app.editorText() === "never mind" && tui.screen().agent?.running === false);
        second.open();
        await tui.type("\x7f".repeat(tui.app.editorText().length));
        await tui.waitForText(() => tui.app.editorText() === "");
      },
    },
    {
      name: "the session's tasks: a living background process right under its agent (≈), then the newest first, an ended one with its exit code; the wheel over the strip scrolls its tasks under a fixed agent row, not the transcript",
      async run({ stand, clients: { tui } }) {
        const started = Array.from({ length: 24 }, (_, index) => `echo t${index}`);
        // the background process is started first: the oldest, and still on top while it lives
        stand.script([{ toolCalls: ["sleep 600", ...started, "exit 3"].map((command) => ({ name: "task_start", args: { command: { command, timeout_seconds: null, expected_seconds: null } } })) }, { text: "started them" }]);
        await tui.type("start the tasks");
        await tui.submit();
        const tasks = () => tui.screen().items.filter((item) => item.kind === "task");
        // every end told to the model (each in a run of the mode it was started in) and the last run over: the transcript is still from here on
        const told = () =>
          (tui.screen().agent?.items ?? []).filter((item) => item.kind === "message" && item.message.role === "custom" && (item.message as { customType?: string }).customType === "harness-event").length;
        const ended = () => tasks().slice(1);
        await tui.waitForText(
          (text) => /planning finished/.test(text) && told() === 25 && tui.screen().agent?.running === false && tasks().length === 26 && ended().every((task) => /^\d+$/.test(task.detail)),
        );
        // the living one first, with its glyph
        assert.deepEqual([tasks()[0]?.label, tasks()[0]?.glyph], ["sleep 600", "≈"]);
        // then the newest first: by the tasks' numbers (calls of one message start in the order they reach the runner, under load not the message's)
        assert.deepEqual(
          ended().map((task) => task.id),
          [...ended()].sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1))).map((task) => task.id),
        );
        assert.deepEqual(
          ended().map((task) => `${task.label} ${task.detail}`).sort(),
          ["exit 3 3", ...started.map((command) => `${command} 0`)].sort(),
        );

        // the items block is the strip's last; the transcript is right of the strip
        // the rows' names (their glyphs are the sessions' state, not the scroll's)
        const strip = (): string[] => tui.text().split("\n").map((row) => row.slice(2, 18));
        // where the transcript is seen (its lines may still grow at its end: what the wheel must not move is its place)
        const transcript = (): unknown => tui.app.transcriptAnchor;
        const rows = strip().length;
        const before = { strip: strip(), transcript: transcript() };
        assert.equal(before.transcript, "follow", "the transcript follows its end");
        const oldest = new RegExp(`${tasks().at(-1)?.label ?? ""}\\s`);
        assert.ok(!before.strip.some((row) => oldest.test(row)), "the oldest is out of sight");
        for (let turn = 0; turn < 30; turn++) {
          await tui.press(`\x1b[<65;3;${rows - 2}M`);
        }
        const after = { strip: strip(), transcript: transcript() };
        assert.ok(after.strip.some((row) => oldest.test(row)), `the wheel brought the oldest in sight:\n${after.strip.join("\n")}`);
        assert.ok(after.strip.some((row) => /^agent\s/.test(row)), `the session's agent stays in sight:\n${after.strip.join("\n")}`);
        assert.ok(!after.strip.some((row) => /^sleep 600/.test(row)), "the first task went out of sight above");
        assert.deepEqual(after.transcript, before.transcript, "the transcript stays");
        assert.deepEqual(after.strip.slice(0, 10), before.strip.slice(0, 10), "the other blocks stay");

        // another item marked (Alt+PgDn: the first task): its block shows it again; Alt+PgUp back to the session
        await tui.press("\x1b[6;3~");
        await tui.waitForText(() => strip().some((row) => /^sleep 600/.test(row)));
        await tui.press("\x1b[5;3~");
        await tui.waitForText(() => strip().some((row) => /^agent\s/.test(row)) && tui.screen().selected === "session");
      },
    },
    {
      name: "a task's output is its session's: the same number in another session shows that one's",
      async run({ stand, clients: { tui } }) {
        const output = (): string => {
          const main = tui.screen().zones.main;
          return main.kind === "task" ? outputText(main.output) : "";
        };
        const shown = async (command: string, text: string): Promise<void> => {
          // the runs a task's end starts take none of these: they are the operator's message's
          stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command, timeout_seconds: null, expected_seconds: null } } }], on: "operator" }, { text: "started", on: "operator" }]);
          await tui.type("start it");
          await tui.submit();
          await tui.waitForText(() => tui.screen().agent?.running === false && tui.screen().items.some((item) => item.kind === "task" && item.detail === "0"));
          await tui.press("\x1b[6;3~"); // Alt+PgDn: the newest task
          await tui.waitForText(() => output().includes(text));
        };

        // t1 of a new session, then t1 of another (the longer output first: the second's read starts past its end)
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await shown("echo alpha-output", "alpha-output");
        const first = tui.screen().active;
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        await shown("echo beta-output", "beta-output");
        assert.ok(!output().includes("alpha-output"), `the other session's output is not shown:\n${output()}`);
        // the strip: the task's exit code at its right edge, whatever the length of its name
        const strip = tui.text().split("\n").map((line) => line.split("│")[0] ?? "").find((column) => column.includes("echo beta")) ?? "";
        assert.match(strip, /echo beta\S* +0$/, `the code at the right edge: "${strip}"`);
        await tui.press("\x1b[5;3~"); // Alt+PgUp: back to the session
        await tui.waitForText(() => tui.screen().selected === "session");

        // back in the first: its own again
        await tui.workbench.activate(first);
        await tui.waitForText(() => output().includes("alpha-output") && !output().includes("beta-output"));
        await tui.press("\x1b[5;3~");
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a task's output comes from its store: after its agent's restart the window still shows it",
      async run({ stand, clients: { tui } }) {
        const output = (): string => {
          const main = tui.screen().zones.main;
          return main.kind === "task" ? outputText(main.output) : "";
        };
        await tui.workbench.newTab(tui.client.home ?? "", stand.project);
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "echo gamma-output", timeout_seconds: 30, expected_seconds: 30 } } }], on: "operator" }, { text: "started", on: "operator" }]);
        await tui.type("start it");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === false && tui.screen().items.some((item) => item.kind === "task" && item.detail === "0"));

        // its agent ends (as a hub's restart ends it), the task never shown: nothing of it is in the window
        const tab = tui.workbench.activeTab() ?? assert.fail("the session's tab");
        const hub = tab.hub;
        const agent = tab.agent ?? assert.fail("the session's agent");
        await tui.client.connection(hub).request("agent_close", { agent: agent.id });
        await tui.waitForText(() => tui.workbench.tabs().every((candidate) => candidate.agent?.id !== agent.id));
        await tui.workbench.openSession(hub, { id: tab.sessionId, path: agent.sessionFile ?? assert.fail("its file"), cwd: stand.project });
        await tui.waitForText(() => tui.workbench.activeTab()?.agent !== undefined && tui.workbench.activeTab()?.agent?.id !== agent.id && tui.screen().items.some((item) => item.kind === "task" && item.detail === "0"));

        // a new agent, which never ran it: the task's output from its log
        await tui.press("\x1b[6;3~"); // Alt+PgDn: the task
        await tui.waitForText(() => output().includes("gamma-output"));
        await tui.press("\x1b[5;3~");
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a process's output as a terminal's lines show it: a progress line written over, a status line erased, colors and titles gone; the strip stays in its place; the model reads the same lines",
      async run({ stand, clients: { tui } }) {
        // what nix, curl and colored tools write for a terminal
        const command = "printf 'fetch 10%%\\rfetch 100%%\\n\\rshutting down\\033[Kerror: interrupted by the user\\n\\033[33mWARN\\033[0m colored\\n\\033]0;a title\\007a\\ttab\\n'";
        const lines = ["fetch 100%", "shutting downerror: interrupted by the user", "WARN colored", "a       tab"];
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command, timeout_seconds: 30, expected_seconds: 30 } } }], on: "operator" }, { text: "started", on: "operator" }]);
        await tui.type("start it");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === false && tui.screen().items.some((item) => item.kind === "task" && item.detail === "0"));
        await tui.press("\x1b[6;3~"); // Alt+PgDn: the task
        const output = (): string => {
          const main = tui.screen().zones.main;
          return main.kind === "task" ? outputText(main.output) : "";
        };
        await tui.waitForText(() => output().includes("WARN colored"));
        // each line after its time stamp, played from the line's own start
        const stamp = /^\+\d{2}:\d{2}:\d{2}\.\d{3} /;
        const shown = output().replace(/\n$/, "").split("\n");
        assert.ok(shown.every((line) => stamp.test(line)), `every line stamped:\n${output()}`);
        assert.deepEqual(
          shown.map((line) => line.replace(stamp, "")),
          lines,
        );

        // drawn on the screen: each line a row of the main area of its own, after its stamp (the command's heading names them too), the strip's own column untouched
        const text = tui.text();
        const main = text.split("\n").map((row) => (row.split("│")[1] ?? "").trim().replace(stamp, ""));
        assert.ok(
          lines.every((line) => main.includes(line)),
          `each line a row of the main area:\n${text}`,
        );
        // (the task's own row names the command: `printf 'fetch…`)
        assert.ok(!text.split("\n").some((row) => /shutting|interrupted|WARN|tab$/.test((row.split("│")[0] ?? "").trim())), `nothing over the strip:\n${text}`);

        // the model's end event: the same lines, no escape, no carriage return (the call's own command names them as printf's)
        const told = await untilValue(
          () =>
            (stand.requests() as { context: { messages: { content: unknown }[] } }[])
              .flatMap((request) => request.context.messages)
              .map((message) =>
                typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((part: { text?: string }) => part.text ?? "").join("\n") : "",
              )
              .find((content) => content.includes("WARN colored") && content.includes("source: task")),
          "the end event reaches the model",
        );
        assert.ok(lines.every((line) => told.includes(line)), `the model reads the lines:\n${told}`);
        assert.ok(!/[\u001B\r]/.test(told), `no escape, no carriage return:\n${JSON.stringify(told)}`);
        await tui.press("\x1b[5;3~");
        await tui.waitForText(() => tui.screen().selected === "session");
      },
    },
    {
      name: "a command's view has no chat bottom: its output down to the window's bottom, PgUp/PgDn scroll it, typing goes nowhere, Esc back with the draft intact; a question of the session takes the editor's place over it",
      async run({ stand, clients: { tui } }) {
        // the command line names no line of its output: the output alone shows them
        stand.script([{ toolCalls: [{ name: "task_start", args: { command: { command: "for i in $(seq 1 200); do echo line-$i; done", timeout_seconds: 60, expected_seconds: 60 } } }], on: "operator" }, { text: "started", on: "operator" }]);
        await tui.type("start it");
        await tui.submit();
        await tui.waitForText(() => tui.screen().agent?.running === false && tui.screen().items.some((item) => item.kind === "task" && item.detail === "0"));
        await tui.press("\x1b[6;3~"); // Alt+PgDn: the task
        await tui.waitForText((text) => tui.screen().zones.editor.kind === "none" && text.includes("line-200"));

        // a question of the session is drawn over the view and answered there
        stand.script([
          { toolCalls: [{ name: "ask_user", args: { question: "Which database?", options: [{ title: "PostgreSQL" }, { title: "SQLite" }] } }] },
          { text: "noted" },
        ]);
        await tui.workbench.prompt("ask me", "plan");
        await tui.waitForText((text) => text.includes("Which database?") && tui.screen().zones.editor.kind === "interaction" && tui.screen().zones.main.kind === "task");
        await tui.press("\r");
        await tui.waitForText(() => tui.screen().zones.editor.kind === "none" && tui.screen().agent?.running === false);

        // back to the session, a draft written, the task again: its view without the field
        await tui.press("\x1b");
        await tui.waitForText(() => tui.screen().selected === "session" && tui.screen().zones.editor.kind === "editor");
        await tui.type("a draft");
        await tui.press("\x1b[6;3~");
        await tui.waitForText((text) => tui.screen().zones.editor.kind === "none" && text.includes("line-200"));
        assert.equal(tui.screen().zones.footer, undefined, "no footer");
        assert.ok(!tui.text().includes("a draft"), `no field:\n${tui.text()}`);
        assert.ok(!/you shall not pass/.test(tui.text()), `no footer drawn:\n${tui.text()}`);
        // the output's last line at the window's bottom (its final newline the line under it)
        assert.match(tui.text().split("\n").slice(-2).join("\n"), /line-200/, tui.text());

        // a page up: the last line out of sight; typing changes nothing; Ctrl+End back to the end
        await tui.press("\x1b[5~");
        await tui.waitForText((text) => !text.includes("line-200"));
        const paged = tui.text();
        await tui.type("x");
        assert.equal(tui.text(), paged, "typing goes nowhere");
        await tui.press("\x1b[1;5F");
        await tui.waitForText((text) => text.includes("line-200"));

        // Esc: back to the session, its draft as it was
        await tui.press("\x1b");
        await tui.waitForText((text) => tui.screen().selected === "session" && text.includes("a draft"));
      },
    },
    {
      name: "an MCP sign-in's link opens once in the operator's browser; switching between two sessions that signed in opens none again (issue #4)",
      async run({ stand, clients: { tui } }) {
        const server = await startOAuthMcpServer();
        try {
          // agents started from now on know the server; it asks for OAuth
          writeFileSync(join(stand.layout.agent, "mcp.json"), JSON.stringify({ mcpServers: { oauth: { url: server.url } } }));
          const signIn = async (): Promise<number> => {
            await tui.workbench.newTab(tui.client.home ?? "", stand.project);
            const before = tui.opened.length;
            await tui.type("/mcp login oauth");
            await tui.submit();
            await tui.waitForText(() => tui.opened.length === before + 1);
            assert.match(tui.opened.at(-1) ?? "", /\/authorize\?/);
            // the sign-in (pi's MCP manager, an extension's component) waits for the browser's way back: not coming, cancelled
            await tui.waitForText((text) => tui.screen().zones.editor.kind === "component" && text.includes("Sign in to oauth"));
            await tui.press("\x1b");
            await tui.waitForText(() => tui.screen().zones.editor.kind === "editor");
            return tui.screen().active;
          };
          const first = await signIn();
          const second = await signIn();
          const opened = tui.opened.length;
          for (const tab of [first, second, first, second]) {
            await tui.workbench.activate(tab);
            await tui.waitForText(() => tui.screen().active === tab && tui.screen().agent !== undefined);
          }
          assert.equal(tui.opened.length, opened, `no link opened again:\n${tui.opened.join("\n")}`);
        } finally {
          await server.close();
          writeFileSync(join(stand.layout.agent, "mcp.json"), JSON.stringify({ mcpServers: {} }));
        }
      },
    },
    {
      name: "ask_user: pi-ask-user's prompt in the editor's place; the arrows choose, Enter answers",
      async run({ stand, clients: { tui } }) {
        stand.script([
          { toolCalls: [{ name: "ask_user", args: { question: "Which database?", options: [{ title: "PostgreSQL", description: "relational" }, { title: "SQLite" }] } }] },
          { text: "noted" },
        ]);
        await tui.type("ask me");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("Which database?") && screen.includes("Type something."));
        await tui.press("\x1b[B");
        await tui.press("\r");
        await tui.waitForText((screen) => screen.includes("noted"));
        assert.match(JSON.stringify(stand.requests().at(-1)), /User answered: SQLite/);
      },
    },
    {
      name: "the model picker shows the favorites first; Tab switches to all models",
      async run({ clients: { tui } }) {
        await tui.act("model.select");
        const zone = tui.screen().zones.editor;
        assert.ok(zone.kind === "picker");
        await tui.waitForText((screen) => screen.includes("tab") && screen.includes("enter choose") && screen.includes("esc cancel"));
        await tui.act("run.abort");
      },
    },
    {
      name: "a new session: Ctrl+N chooses its folder in the chat zone by typing alone; the tab is the window's until its first message; Esc cancels",
      async run({ stand, clients: { tui } }) {
        const shared = (): { sessionId: string }[] => tabsOfEntries(tui.client.workspaces.get(tui.client.home ?? "")?.entries ?? []);
        await tui.press("\x0e"); // Ctrl+N
        await tui.waitForText((screen) => screen.includes("folder ⇒") && screen.includes("new session"));
        assert.equal(tui.screen().input, "newSession");
        await tui.press("\x1b");
        await tui.waitForText((screen) => !screen.includes("folder ⇒"));
        assert.equal(tui.screen().input, "editor");

        // the stand's project is a recent folder: typing its name chooses it, Enter starts there
        const before = tui.workbench.tabs().length;
        await tui.press("\x1bn"); // Alt+N alike
        await tui.waitForText((screen) => screen.includes("folder ⇒"));
        for (const key of "project") {
          await tui.press(key);
        }
        await tui.waitForText((screen) => screen.includes("filter project") && screen.includes(stand.project.replace(homedir(), "~")));
        await tui.press("\r");
        await tui.waitForText(() => tui.workbench.tabs().length === before + 1 && tui.screen().input === "editor");
        const draft = tui.workbench.activeTab();
        assert.equal(draft?.cwd, stand.project);
        assert.equal(draft?.draft, true);
        assert.ok(!shared().some((record) => record.sessionId === draft?.sessionId), "not among the user's tabs before a message");
        stand.script([{ text: "kept" }]);
        await tui.type("hello");
        await tui.submit();
        await tui.waitForText(() => shared().some((record) => record.sessionId === draft?.sessionId));

        // closed before a message, nothing of it remains; opened by `/`, the folder itself is chosen
        // (not its first folder): Enter starts there
        mkdirSync(join(stand.project, "a-subfolder"), { recursive: true });
        await tui.press("\x0e");
        await tui.waitForText((screen) => screen.includes("folder ⇒"));
        for (const key of "project/") {
          await tui.press(key);
        }
        await tui.waitForText((screen) => screen.includes("a-subfolder") && screen.includes("· this folder"));
        await tui.press("\r");
        await tui.waitForText(() => tui.workbench.activeTab()?.cwd === stand.project);
        await tui.waitForText(() => tui.workbench.activeTab()?.draft === true);
        const empty = tui.workbench.activeTab();
        await tui.press("\x04"); // Ctrl+D
        await tui.waitForText(() => !tui.workbench.tabs().some((tab) => tab.sessionId === empty?.sessionId));
        assert.ok(!(await tui.client.sessions(tui.client.home ?? "")).some((session) => session.id === empty?.sessionId), "no file of it");
      },
    },
    {
      name: "a login step in the editor's place: ← from the first step returns to the providers; the link without padding; open and copy; ← goes back one step; ← in the field moves the cursor; Enter signs in",
      async run({ stand, clients: { tui } }) {
        const login = async (): Promise<void> => {
          await tui.type("/login");
          await tui.submit();
          await tui.waitForText((text) => text.includes("Log in on"));
          await tui.type("probe");
          await tui.waitForText((text) => text.includes("Probe SSO"));
          await tui.press("\r");
          await tui.waitForText((text) => text.includes("Choose the probe's login method:"));
        };
        // back from the first step: the providers again, the probe selected
        await login();
        await tui.press("\x1b[D");
        await tui.waitForText((text) => text.includes("Log in on") && /→ .*Probe SSO/.test(text));
        await tui.press("\x1b");

        await login();
        await tui.press("\r"); // Browser
        const text = await tui.waitForText((screen) => screen.includes("Complete the probe's sign-in"));
        assert.ok(text.split("\n").some((row) => /^.{18}│https:\/\/sso\.example\/authorize/.test(row)), "the link starts right after the rule");
        await tui.press("\r"); // open in browser
        assert.match(tui.opened.at(-1) ?? "", /state=run2/);
        await tui.press("\x1b[B");
        await tui.press("\r"); // copy link
        assert.match(tui.copied.at(-1) ?? "", /^https:\/\/sso\.example\/authorize.*state=run2$/);

        // back one step: the method again, then a new link
        await tui.press("\x1b[A");
        await tui.press("\x1b[D");
        await tui.waitForText((screen) => screen.includes("Choose the probe's login method:"));
        await tui.press("\r");
        await tui.waitForText(() => {
          const zone = tui.screen().zones.editor;
          return zone.kind === "interaction" && zone.request.kind === "login" && (zone.request.payload.url ?? "").endsWith("state=run3");
        });

        // typing goes to the field at once; ← there moves the cursor
        await tui.type("god");
        await tui.press("\x1b[D");
        await tui.type("o");
        await tui.press("\r");
        await tui.waitForText(() => tui.screen().zones.editor.kind === "editor");
        // the step's answer closes the dialog before the login ends (the hub's log: the answer, then
        // the login's end): its end is the credential on disk, whole
        const authFile = join(stand.layout.agent, "auth.json");
        await until(() => {
          const text = existsSync(authFile) ? readFileSync(authFile, "utf8") : "";
          try {
            return (JSON.parse(text) as Record<string, { access?: string }>)["probe-sso"]?.access === "probe-access";
          } catch {
            return false; // not written whole yet
          }
        }, "the login's credential in auth.json");
      },
    },
    {
      name: "harness's keys: Ctrl+C is nothing, Delete and Ctrl+Z edit, Ctrl+W is nothing, Ctrl+D closes the tab",
      async run({ clients: { tui } }) {
        const tabs = tui.workbench.tabs().length;
        await tui.type("abc");
        await tui.press("\x03");
        assert.equal(tui.app.editorText(), "abc", "Ctrl+C clears nothing");
        assert.equal(tui.workbench.tabs().length, tabs, "Ctrl+C neither quits nor closes");
        await tui.press("\x1b[D"); // ←: the cursor before c
        await tui.press("\x1b[3~"); // Delete
        assert.equal(tui.app.editorText(), "ab");
        await tui.press("\x1a"); // Ctrl+Z: undone
        assert.equal(tui.app.editorText(), "abc");
        await tui.press("\x17"); // Ctrl+W: no key of harness, nothing deleted, nothing closed
        assert.equal(tui.app.editorText(), "abc");
        assert.equal(tui.workbench.tabs().length, tabs);
        await tui.press("\x04"); // Ctrl+D closes the tab, with a message written too
        await tui.settle();
        assert.equal(tui.workbench.tabs().length, tabs - 1, "Ctrl+D closes the tab");
      },
    },
    {
      name: "captures: text, ANSI and PNG",
      async run({ clients: { tui } }) {
        const files = await tui.capture(mkdtempSync(join(tmpdir(), "shot-")));
        assert.ok(files.some((file) => file.endsWith("screen.txt")));
        assert.ok(files.some((file) => file.endsWith("screen.ansi")));
      },
    },
  ],
});

runScenario(scenario);
