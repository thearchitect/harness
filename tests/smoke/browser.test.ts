// A browser of this machine for a session of another hub, through the window that lends it (on the
// bundle: its browser host, its browser MCP server, the bridge): the window's machine (L) lends its
// `browser` to hub R (every server that can be lent is, by default); R's agent gets
// `browser-on-<machine>` and runs a script — in L's browser host, on L's `default`. The machine's last
// window gone from R, its servers leave R's sessions.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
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
  test("a session of hub R runs a script in the browser of the window's machine; the window gone, the server is gone", async () => {
    const lender = await createStand({ bundle: bundle ?? "", name: "laptop" });
    const borrower = await createStand({ bundle: bundle ?? "", name: "remote" });
    stands.push(lender, borrower);
    // the bridge of R's agent reaches R by its socket; the browser server L starts reaches L by its own
    await borrower.connect("unix");
    await lender.connect("unix");

    // the window: this machine's hub at home, R besides; R may use this machine's browser (as every server, by default)
    const window = new ClientModel(memoryStore(), new ClientSettings());
    await window.addConnection(await lender.connect(), { home: true, name: "local" });
    const toRemote = await borrower.connect();
    await window.addConnection(toRemote, { home: false, name: "remote" });
    await until(() => readLogs(borrower.layout.log, { sources: ["hub"] }).some((record) => record.event === "mcp_offer" && Array.isArray(record.servers) && record.servers.includes("browser")), "R knows what the machine lends");

    const call = { name: "codemode", args: { code: 'const r = await tools.mcp__browser_on_alice_harness__run({ url: "data:text/html,<title>lent</title>", script: "return await page.title();" }); text(r.content[0].text);' } };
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

    // the machine's one window leaves R: its servers leave R's sessions, a call finds none
    toRemote.close();
    const tried = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "codemode");
    await client.call(agent.id, { type: "harness_prompt", text: "again", mode: "build" });
    const again = JSON.stringify((await tried).result);
    assert.doesNotMatch(again, /lent/, "no page of the lender's browser");
    assert.match(again, /mcp__browser_on_alice_harness__run/, "the tool is not there");
    window.dispose();
  });

  test("a lent browser's script fills in a secret of R's session and takes one into it: the values go by R's hub alone, in no log of either", async () => {
    const PASSWORD = "lent-hunter2-secret";
    const lender = await createStand({ bundle: bundle ?? "", name: "laptop" });
    const borrower = await createStand({ bundle: bundle ?? "", name: "remote" });
    stands.push(lender, borrower);
    await borrower.connect("unix");
    await lender.connect("unix");
    const window = new ClientModel(memoryStore(), new ClientSettings());
    await window.addConnection(await lender.connect(), { home: true, name: "local" });
    await window.addConnection(await borrower.connect(), { home: false, name: "remote" });
    await until(() => readLogs(borrower.layout.log, { sources: ["hub"] }).some((record) => record.event === "mcp_offer" && Array.isArray(record.servers) && record.servers.includes("browser")), "R knows what the machine lends");

    const page = 'data:text/html,<input id="password"><input id="code" value="lent-code-777">';
    const script = 'await secrets.fill("#password", "SITE_PASSWORD"); await secrets.take("#code", "PAGE_CODE"); return await page.inputValue("#password");';
    const call = { name: "codemode", args: { code: `const r = await tools.mcp__browser_on_alice_harness__run({ url: ${JSON.stringify(page)}, secrets: ["SITE_PASSWORD"], script: ${JSON.stringify(script)} }); text(r.content.map((part) => part.text).join("\\n"));` } };
    borrower.script([{ toolCalls: [call] }, { text: "ran" }]);
    const client = await borrower.connect();
    const { agent } = await client.request("agent_start", { cwd: borrower.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    await client.call(agent.id, { type: "harness_secret_give", name: "SITE_PASSWORD", value: PASSWORD });

    const ran = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && (record as { toolName?: string }).toolName === "codemode");
    await client.call(agent.id, { type: "harness_prompt", text: "log in there", mode: "build" });
    const result = JSON.stringify((await ran).result);
    assert.match(result, /\*{16}/, `the typed value masked: ${result}`);
    assert.match(result, /\$PAGE_CODE taken/);
    assert.deepEqual(await client.call(agent.id, { type: "harness_secret_give", name: "PAGE_CODE", value: "lent-code-777" }), { name: "PAGE_CODE" }, "kept by R's agent");
    const logs = JSON.stringify([readLogs(lender.layout.log, {}), readLogs(borrower.layout.log, {}), borrower.requests()]);
    assert.ok(!logs.includes(PASSWORD), "the value in no log");
    window.dispose();
  });
});
