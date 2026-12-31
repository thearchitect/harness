// A file an agent of another machine's hub shows (display_file): its card in the transcript with
// the TUI's actions; the window copies it in the background (client/files/, in pieces) into its own
// home; `save` puts it into the downloads folder, `copy path` gives the copy's path, `/files` takes
// the same actions by keyboard. The web's row: web.test.ts.

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const drivers: TuiDriver[] = [];
after(async () => {
  for (const driver of drivers) {
    driver.stop();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** A PDF of three pieces of files_get: bytes no text decodes. */
function pdf(): Buffer {
  const body = Buffer.alloc(600 * 1024);
  for (let at = 0; at < body.length; at += 1) {
    body[at] = at % 251;
  }
  return Buffer.concat([Buffer.from("%PDF-1.7\n"), body]);
}

/**
 * A click (press and release) on a text of the screen: the first line holding `line`, at `label` in it.
 * Found on the window's last frame: a notice told before (the status line above the editor) moves
 * the transcript up a row once it is drawn, and a click placed by the frame before it misses.
 */
async function click(tui: TuiDriver, line: string, label: string): Promise<void> {
  await tui.settle();
  const lines = tui.text().split("\n");
  const row = lines.findIndex((text) => text.includes(line));
  const column = (lines[row] ?? "").indexOf(label, (lines[row] ?? "").indexOf(line));
  assert.ok(row >= 0 && column >= 0, `"${label}" of "${line}" on the screen`);
  await tui.press(`\x1b[<0;${column + 1};${row + 1}M`);
  await tui.press(`\x1b[<0;${column + 1};${row + 1}m`);
}

test("a file shown by another machine's agent: copied in the background; save, copy path, and /files by keyboard", async () => {
  const local = await createStand();
  const far = await createStand({ name: "far" });
  stands.push(local, far);
  const open = (stand: Stand): Promise<HubConnection> => HubConnection.open(inProcessTransport(stand.hub), { client: "tui" });
  const tui = await TuiDriver.start(() => open(local), { cwd: local.project, remotes: [{ name: "far", ssh: "far.example" }], connectRemote: () => open(far) });
  drivers.push(tui);
  await until(() => tui.client.hubs.get("far")?.state === "online", "far online");

  const report = join(far.project, "report.pdf");
  const bytes = pdf();
  writeFileSync(report, bytes);
  far.script([{ toolCalls: [{ name: "display_file", args: { path: report } }] }, { text: "shown" }]);
  await tui.workbench.newTab("far", far.project);
  await tui.type("show me the report");
  await tui.submit();
  // its card, and its actions under it
  await tui.waitForText((screen) => screen.includes("open  save  folder  copy  copy path  hub path") && screen.includes("report.pdf · 600 KB · application/pdf"));

  // the copy, made in the background in pieces, with the card's time
  const session = tui.workbench.activeTab()?.sessionId ?? "";
  const copy = join(tui.home, "client", "files", "far", session, "report.pdf");
  await until(() => existsSync(copy), "the copy whole");
  assert.deepEqual(readFileSync(copy), bytes, "the file's bytes");
  assert.equal(Math.floor(statSync(copy).mtimeMs), Math.floor(statSync(report).mtimeMs), "the card's time");

  // save: into the downloads folder
  await click(tui, "open  save  folder", "save");
  await tui.told("saved to");
  assert.deepEqual(readFileSync(join(tui.home, "Downloads", "report.pdf")), bytes);

  // copy path: the copy's
  await click(tui, "open  save  folder", "copy path");
  await tui.told("the path is copied");
  assert.equal(tui.copied.at(-1), copy);

  // by keyboard: /files, the file, its action
  await tui.type("/files");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("Files shown in this session"));
  await tui.press("\r");
  await tui.waitForText((screen) => screen.includes("copy path") && !screen.includes("Files shown in this session"));
  await tui.type("folder");
  await tui.press("\r");
  await until(() => tui.files.length > 0, "the folder opened");
  assert.deepEqual(tui.files, [{ effect: "reveal", path: copy }]);
});
