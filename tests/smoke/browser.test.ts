// A browser of this machine for a session of another hub, through the window that lends it (on the
// bundle: its browser host, its browser MCP server, the bridge): the window's machine (L) lends its
// `browser` to hub R (`mcp.offerTo`); R's agent gets `browser-on-<machine>` and runs a script — in L's
// browser host, on L's `default`. The window gone from R, the server stays and says the machine is not
// reachable.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { OFFER_SETTING } from "#client/model/mcp-lending.ts";
import { ClientSettings } from "#client/settings/client-settings.ts";
import { readLogs } from "#hub/log-files.ts";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const stands: Stand[] = [];
after(async () => {
  for (const stand of stands) {
    await stand.down();
  }
});

describe("browsers across machines", { skip: bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false }, () => {
  test("a session of hub R runs a script in the browser of the window's machine; the window gone, the machine is not reachable", async () => {
    const lender = await createStand({ bundle: bundle ?? "", name: "laptop" });
    const borrower = await createStand({ bundle: bundle ?? "", name: "remote" });
    stands.push(lender, borrower);
    // the bridge of R's agent reaches R by its socket; the browser server L starts reaches L by its own
    await borrower.connect("unix");
    await lender.connect("unix");

    // the window: this machine's hub at home, R besides; R may use this machine's browser
    const window = new ClientModel(new ClientSettings());
    await window.addConnection(await lender.connect(), { home: true, name: "local" });
    const toRemote = await borrower.connect();
    await window.addConnection(toRemote, { home: false, name: "remote" });
    await window.ui.set(OFFER_SETTING, { remote: ["browser"] });
    await until(() => readLogs(borrower.layout.log, { sources: ["hub"] }).some((record) => record.event === "mcp_offer" && JSON.stringify(record.servers) === '["browser"]'), "R knows what the machine lends");

    const call = { name: "codemode", args: { code: 'const r = await tools.mcp__browser_on_harness__run({ url: "data:text/html,<title>lent</title>", script: "return await page.title();" }); text(r.content[0].text);' } };
    borrower.script([{ toolCalls: [call] }, { text: "ran" }, { toolCalls: [call] }, { text: "tried" }]);
    const client = await borrower.connect();
    const { agent } = await client.request("agent_start", { cwd: borrower.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });

    const ran = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "codemode");
    ran.catch(() => undefined);
    const tail = (stand: Stand): string =>
      readLogs(stand.layout.log, {})
        .filter((record) => /channel|mcp|browser|tool_start|tool_end|warn|error|request|prompt/.test(JSON.stringify(record)))
        .map((record) => JSON.stringify(record).slice(0, 400))
        .join("\n");
    let result: Awaited<typeof ran>;
    try {
      await client.call(agent.id, { type: "harness_prompt", text: "use the operator's browser", mode: "build" });
      result = await ran;
    } catch (error) {
      throw new Error(`${String(error)}\nR:\n${tail(borrower)}\nL:\n${tail(lender)}`);
    }
    assert.match(JSON.stringify(result.result), /lent/, "the title of a page of the lender's default browser");
    assert.ok(
      readLogs(lender.layout.log, { sources: ["hub"] }).some((record) => record.event === "channel_open" && record.server === "browser" && String(record.caller).startsWith("remote/")),
      "the lender's hub ran its browser server for R's agent",
    );

    // the window leaves R: the server stays, its calls say why they cannot go
    toRemote.close();
    const tried = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "codemode");
    await client.call(agent.id, { type: "harness_prompt", text: "again", mode: "build" });
    assert.match(JSON.stringify((await tried).result), /the machine harness is not reachable: its window closed/);
    window.dispose();
  });
});
