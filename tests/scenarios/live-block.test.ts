// The message being written is drawn at the transcript's end with its calls; the calls are the
// message's own. A message that ends while another tab is shown leaves none of its calls under the
// next one: back on the tab, the next message being written shows only itself, and the calls stand
// where they belong, above it.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { agentKey } from "#client/model/client-model.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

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

test("a message's calls stay its own: ended while another tab was shown, they are not drawn under the next message", async () => {
  const stand = await createStand({});
  stands.push(stand);
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] }), { cwd: stand.project });
  drivers.push(tui);
  const node = tui.client.home ?? "";

  // the first message with its two reads, held while being written
  stand.script([
    { text: "looking at both", toolCalls: [{ name: "read", args: { path: "alpha-file.txt" } }, { name: "read", args: { path: "beta-file.txt" } }], pause: "first" },
    { text: "the second message", pause: "second" },
  ]);
  await tui.type("read both");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("alpha-file.txt") && screen.includes("beta-file.txt"));
  const tab = tui.workbench.activeTab();
  assert.ok(tab?.agent !== undefined);
  const model = (): ReturnType<typeof tui.client.full.get> => tui.client.full.get(agentKey(node, tab.agent?.id ?? ""));

  // another tab shown while the first message ends and the second is being written
  await tui.workbench.newTab(node, stand.project);
  await tui.settle();
  stand.open("first");
  await tui.waitForText(() => JSON.stringify(model()?.streaming?.content ?? []).includes("the second message"));

  // back: the message being written is the second alone; the reads stand above it
  await tui.workbench.activate(tab.index);
  await tui.waitForText((screen) => screen.includes("the second message"));
  const screen = tui.text();
  assert.ok(screen.lastIndexOf("beta-file.txt") < screen.indexOf("the second message"), `the reads are drawn under the second message:\n${screen}`);
  stand.open("second");
  await tui.waitForText(() => model()?.streaming === undefined && tui.screen().agent?.running === false);
});
