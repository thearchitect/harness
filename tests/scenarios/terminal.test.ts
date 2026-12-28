// The session's terminal: Ctrl/Alt+/ shows a shell in the session's directory over the main area;
// hidden, the shell runs on and what it printed meanwhile is there when it shows again; while it is
// shown every key is the shell's (Tab, Ctrl+C, Esc, Ctrl+\, Ctrl+N) but its way out; without the
// kitty protocol Ctrl+/ is the byte 0x1f and Alt+/ is ESC /; another tab hides it, coming back shows
// it; when the shell exits, Enter starts another.

import assert from "node:assert/strict";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setKittyProtocolActive } from "@earendil-works/pi-tui";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const CTRL_SLASH = "\x1b[47;5u";
const ALT_SLASH = "\x1b/";

const stands: Stand[] = [];
const drivers: TuiDriver[] = [];
after(async () => {
  setKittyProtocolActive(false);
  for (const driver of drivers) {
    driver.stop();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** The terminal's lines show `line` and, on a line after it, the shell's prompt waiting. */
function promptAfter(text: string, line: string): boolean {
  const lines = text.split("\n");
  const at = lines.findIndex((candidate) => candidate.includes(line));
  // a prompt with nothing typed after it, to the frame's right edge
  return at >= 0 && lines.slice(at + 1).some((candidate) => /│\$ *│?\s*$/.test(candidate));
}

test("the session's terminal: shown and hidden by its key, the shell runs on, Tab is its, Enter starts another", async () => {
  process.env.SHELL = "/bin/sh"; // the user's shell is theirs; this scenario speaks sh
  const stand = await createStand({});
  stands.push(stand);
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  const project = realpathSync(stand.project);
  const framed = (text: string): boolean => text.includes("╭─ terminal · ");

  // Ctrl+/: the frame, a shell in the session's directory
  setKittyProtocolActive(true);
  await tui.press(CTRL_SLASH);
  await tui.waitForText((text) => framed(text) && text.includes("ctrl+/ hide"));
  await tui.type("PS1='$ '; cd \"$PWD\"; pwd\r");
  // the shell's answer and its prompt after it (the frame's title names the directory already):
  // what is typed before goes into the line still running
  await tui.waitForText((text) => promptAfter(text, `│${project}`));

  // Tab is the shell's: it completes
  await tui.type("echo hello > tabbed-file.txt\r");
  await tui.waitForText((text) => promptAfter(text, "echo hello > tabbed-file.txt"));
  await tui.type("cat tabbed-f");
  await tui.press("\t");
  await tui.type("\r");
  await tui.waitForText((text) => text.includes("hello") && text.includes("tabbed-file.txt"));

  // an arrow in every form this terminal reports it (a repeat among them) reaches the program as the
  // arrow; Ctrl+C ends it
  await tui.type("cat -v\r");
  await tui.press("\x1b[1;1:2A");
  await tui.press("\x1b[1;1A");
  await tui.press("\x1b[1;5D");
  await tui.type("\r");
  await tui.waitForText((text) => text.includes("^[[A^[[A^[[1;5D"));
  await tui.press("\x1b[99;5u");
  await tui.type("echo after-$((2*3))\r");
  await tui.waitForText((text) => text.includes("after-6"));

  // the workbench's keys are the shell's too: Ctrl+\ and Ctrl+N open neither the panel nor a session
  const tabs = tui.workbench.tabs().length;
  await tui.press("\x1c");
  await tui.press("\x1b[110;5u");
  await tui.settle();
  assert.ok(framed(tui.text()) && !tui.screen().zones.overlays.includes("panel"));
  assert.equal(tui.workbench.tabs().length, tabs);
  assert.equal(tui.screen().input, "editor");

  // hidden, the shell runs on: it waits for the test's signal (given once it is hidden) and marks its output
  const go = join(stand.project, "terminal-go");
  const ran = join(stand.project, "terminal-ran");
  // Ctrl+U first: a shell without line editing (a build sandbox's sh) took the Ctrl+N above as a
  // character of the line, which would start this command
  await tui.press("\x15");
  await tui.type(`while [ ! -e ${go} ]; do sleep 0.05; done; echo done-$((20+1)); touch ${ran}\r`);
  await tui.press(CTRL_SLASH);
  await tui.waitForText((text) => !framed(text));
  writeFileSync(go, "");
  await until(() => existsSync(ran), "the hidden terminal's shell ran on");
  await tui.press(ALT_SLASH.replace("\x1b/", "\x1b[47;3u"));
  await tui.waitForText((text) => framed(text) && text.includes("done-21"));

  // another tab hides it, coming back shows it
  const first = tui.workbench.active ?? assert.fail("the window shows a session");
  await tui.workbench.newTab(tui.client.home ?? "", stand.project);
  await tui.waitForText((text) => !framed(text));
  await tui.workbench.activate(first);
  await tui.waitForText((text) => framed(text) && text.includes("done-21"));

  // the shell exits: Enter starts another
  await tui.type("exit\r");
  await tui.waitForText((text) => text.includes("[exited 0] · enter restarts"));
  await tui.press("\r");
  await tui.type("echo again-$((1+1))\r");
  await tui.waitForText((text) => framed(text) && text.includes("again-2"));

  // without the kitty protocol: Tab stays the editor's; Ctrl+/ (0x1f) and Alt+/ (ESC /) toggle
  await tui.press(CTRL_SLASH);
  await tui.waitForText((text) => !framed(text));
  setKittyProtocolActive(false);
  await tui.press("\t");
  assert.ok(!framed(tui.text()), "Tab is not the terminal's key");
  await tui.press("\x1f");
  await tui.waitForText((text) => framed(text));
  await tui.press(ALT_SLASH);
  await tui.waitForText((text) => !framed(text));
});

test("the prompt editor: Ctrl+G opens the draft in $HARNESS_EDITOR in a terminal's frame, again does nothing, its exit puts the text in the message", async () => {
  // an editor that shows the draft and replaces it with the line typed
  process.env.HARNESS_EDITOR = `sh -c 'cat "$0"; echo; IFS= read -r line; printf "%s\\n" "$line" > "$0"'`;
  const stand = await createStand({});
  stands.push(stand);
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  const framed = (text: string): boolean => text.includes("╭─ message · ");
  setKittyProtocolActive(false);

  await tui.type("the first words");
  await tui.press("\x07"); // Ctrl+G
  await tui.waitForText((text) => framed(text) && text.includes("the first words"));
  await tui.press("\x1bg"); // Alt+G again: nothing (the editor has the key; it is no way out)
  assert.ok(framed(tui.text()));
  await tui.type("words from the editor\r");
  await tui.waitForText((text) => !framed(text));
  await tui.waitForText((text) => text.includes("words from the editor"));
  assert.equal(tui.app.editorText(), "words from the editor");
  delete process.env.HARNESS_EDITOR;
});
