// The MCP servers of the operator's machines in another hub's sessions (docs/architecture.md,
// lending): each window of a machine lends its servers to the other hubs it reaches, by its own
// connection — a second window takes nothing from the first, the servers stay while one window of the
// machine lends them and leave with the last, a call in flight told why; the agent knows the machine
// the operator writes from (the selector's `machine`, the hub's word); the panel's LENDING lists the
// window's machine's servers, every one lent by default, a new one at once, what cannot be locked.

import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HubConnection } from "#client/connection.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { WITHHELD_SETTING } from "#client/model/mcp-lending.ts";
import { ClientSettings } from "#client/settings/client-settings.ts";
import type { PanelItem } from "#client/workbench/panel.ts";
import { readLogs } from "#hub/log-files.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand, MCP_PROBE_PATH, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const stands: Stand[] = [];
const drivers: TuiDriver[] = [];
const windows: ClientModel[] = [];
after(async () => {
  for (const driver of drivers) {
    driver.stop();
  }
  for (const window of windows) {
    window.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

const LAPTOP = { user: "artem", hostname: "laptop" };
const MACHINE = "artem@laptop";

/** The last selector of the main agent's last request. */
function lastSelector(requests: unknown[]): string {
  const mine = (requests as { agent: string; context: { messages: { content: unknown }[] } }[]).filter((request) => request.agent === "main").at(-1);
  const texts = (mine?.context.messages ?? []).map((message) =>
    typeof message.content === "string" ? message.content : Array.isArray(message.content) ? (message.content as { text?: string }[]).map((block) => block.text ?? "").join("") : "",
  );
  return texts.flatMap((text) => text.match(/<active-mode [^>]*\/>/g) ?? []).at(-1) ?? "";
}

/** The servers each connection of a hub last offered it, by the connection's id. */
function offered(stand: Stand): Map<string, string[]> {
  const offers = new Map<string, string[]>();
  for (const record of readLogs(stand.layout.log, { sources: ["hub"] })) {
    if (record.event === "mcp_offer") {
      offers.set(String(record.connection), (record.servers as string[]) ?? []);
    } else {
      // another event
    }
  }
  return offers;
}

test("windows of one machine lend by their own connections; the agent knows the machine the operator writes from", async () => {
  const laptop = await createStand({ name: "laptop", account: LAPTOP, mcpProbe: true });
  const remote = await createStand({ name: "remote" });
  stands.push(laptop, remote);
  // the socket the bridges of the remote hub's agents reach it by
  await remote.connect("unix");

  // two windows of the laptop: its hub at home, the remote hub besides
  const open = async (): Promise<{ window: ClientModel; toRemote: HubConnection }> => {
    const window = new ClientModel(memoryStore(), new ClientSettings());
    windows.push(window);
    await window.addConnection(await laptop.connect(), { home: true, name: "local" });
    const toRemote = await remote.connect("unix", { machine: MACHINE });
    await window.addConnection(toRemote, { home: false, name: "remote" });
    return { window, toRemote };
  };
  const first = await open();
  const second = await open();
  await until(() => [...offered(remote).values()].filter((servers) => servers.includes("probe")).length === 2, "both windows lend the probe");

  // the operator's other machine, where the session was started from
  const client = await remote.connect("unix", { machine: "artem@workstation" });
  const { agent } = await client.request("agent_start", { cwd: remote.project });
  await client.request("agent_attach", { agent: agent.id, level: "full" });
  const echo = { name: "codemode", args: { code: 'const r = await tools.mcp__probe_on_artem_laptop__echo({ text: "hi" }); text(r.content[0].text);' } };
  const ran = async (from: HubConnection, text: string): Promise<string> => {
    const done = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && record.toolName === "codemode");
    await from.call(agent.id, { type: "harness_prompt", text, mode: "build" });
    return JSON.stringify((await done).result);
  };

  remote.script([{ toolCalls: [echo] }, { text: "one" }]);
  assert.match(await ran(first.toRemote, "use the laptop's probe"), /echo: hi/);
  assert.match(lastSelector(remote.requests()), /^<active-mode mode="build" machine="artem@laptop" \/>$/, "the machine of the connection the message came from");

  // the second window goes: the first still lends
  second.toRemote.close();
  remote.script([{ toolCalls: [echo] }, { text: "two" }]);
  assert.match(await ran(first.toRemote, "again"), /echo: hi/);

  // the operator writes from another machine: the selector follows, the laptop's server keeps its name
  remote.script([{ toolCalls: [echo] }, { text: "three" }]);
  assert.match(await ran(client, "from the workstation"), /echo: hi/);
  assert.match(lastSelector(remote.requests()), /machine="artem@workstation"/);

  // a call in flight when the laptop's last window goes: refused with why
  const file = join(remote.project, "never");
  const wait = { name: "codemode", args: { code: `const r = await tools.mcp__probe_on_artem_laptop__wait({ file: ${JSON.stringify(file)} }); text(JSON.stringify(r));` } };
  remote.script([{ toolCalls: [wait] }, { text: "refused" }]);
  const refused = nextRecord(client, agent.id, (record) => record.type === "tool_execution_end" && record.toolName === "codemode");
  await client.call(agent.id, { type: "harness_prompt", text: "wait for it", mode: "build" });
  await until(() => existsSync(`${file}.waiting`), "the probe has the call");
  first.toRemote.close();
  assert.match(JSON.stringify((await refused).result), /the machine artem@laptop is not reachable: its window closed/);

  // the machine's servers left the session with its last window
  remote.script([{ toolCalls: [echo] }, { text: "gone" }]);
  const gone = await ran(client, "and now");
  assert.doesNotMatch(gone, /echo: hi/);
  assert.match(gone, /mcp__probe_on_artem_laptop__echo/);
});

test("LENDING: the window's machine's servers, every one lent to another hub by default, a new one at once; what cannot be is locked with why", async () => {
  const laptop = await createStand({ name: "laptop", account: LAPTOP });
  const remote = await createStand({ name: "remote" });
  stands.push(laptop, remote);
  const server = (description: string): Record<string, unknown> => ({ description, command: process.execPath, args: [MCP_PROBE_PATH] });
  const mcpJson = (servers: Record<string, unknown>): void => writeFileSync(join(laptop.layout.agent, "mcp.json"), JSON.stringify({ mcpServers: servers }));
  const servers = { probe: server("The test MCP server"), secret: { ...server("Never lent"), lend: false }, web: { url: "http://127.0.0.1:9/mcp" }, quiet: { ...server("Off here"), enabled: false } };
  mcpJson(servers);

  const tui = await TuiDriver.start(() => laptop.connect("unix"), {
    cwd: laptop.project,
    remotes: [{ name: "remote", ssh: "remote.example" }],
    connectRemote: () => remote.connect("unix", { machine: MACHINE }),
  });
  drivers.push(tui);
  const rows = (): PanelItem[] => tui.workbench.panel().find((section) => section.id === "lending")?.items ?? [];
  /** Whether a server's row is a switch that is on. */
  const on = (name: string): boolean => {
    const item = rows().find((candidate) => candidate.id === `lend.${name}`);
    return item?.kind === "toggle" && item.on;
  };
  const lastOffer = (): string[] | undefined => [...offered(remote).values()].at(-1);
  await until(() => tui.workbench.hubs().some((hub) => hub.name === "remote" && hub.glyph === "") && rows().length === 4, "the remote hub, the laptop's servers");

  // on the remote hub: the probe lent, the others locked with why
  tui.workbench.openPanel("lend.probe", { hub: "remote" });
  assert.deepEqual(
    rows().map((item) => [item.id, item.label, item.kind === "toggle" ? item.on : undefined, item.disabled === true, item.note, item.why]),
    [
      ["lend.probe", "probe", true, false, undefined, undefined],
      ["lend.secret", "secret", false, true, "never lent", "its configuration on this machine never lends it (lend: false)"],
      ["lend.web", "web", false, true, "never lent", "reached by its address, not through a window"],
      ["lend.quiet", "quiet", false, true, "off here", "turned off on this machine (enabled: false)"],
    ],
  );
  await tui.waitForText((screen) => screen.includes("LENDING") && screen.includes("probe") && screen.includes("never lent") && screen.includes("off here"));
  await until(() => JSON.stringify(lastOffer()) === '["probe"]', "the remote hub has the probe");

  // switched off: withheld from that hub alone
  await tui.workbench.choosePanel("lend.probe");
  assert.deepEqual(tui.client.ui.get(WITHHELD_SETTING), { remote: ["probe"] });
  await until(() => JSON.stringify(lastOffer()) === "[]", "the remote hub has it no more");
  assert.equal(on("probe"), false);
  await tui.workbench.choosePanel("lend.probe");
  await until(() => JSON.stringify(lastOffer()) === '["probe"]', "lent again");

  // a server new in mcp.json: lent at once
  mcpJson({ ...servers, fresh: server("New here") });
  await until(() => on("fresh"), "its row, on");
  await until(() => JSON.stringify(lastOffer()) === '["probe","fresh"]', "the remote hub has it");

  // on the window's own hub: every row locked, its servers its own
  tui.workbench.openPanel("lend.probe", { hub: tui.client.home });
  assert.ok(rows().every((item) => item.disabled === true && item.note === "local" && item.why === "this hub is this machine's: its servers are its own"), JSON.stringify(rows()));
});

test("LENDING of a machine with no server to lend: one locked row says so", async () => {
  const laptop = await createStand({ name: "laptop", account: LAPTOP });
  stands.push(laptop);
  const tui = await TuiDriver.start(() => laptop.connect("unix"), { cwd: laptop.project });
  drivers.push(tui);
  await until(() => tui.client.hubStatus(tui.client.home ?? "")?.mcpServers !== undefined, "the hub listed its servers");
  tui.workbench.openPanel("keep.awake");
  assert.deepEqual(
    tui.workbench.panel().find((section) => section.id === "lending")?.items,
    [{ kind: "value", id: "lend.", label: "nothing to lend", value: "", disabled: true, why: "this machine has no MCP server to lend" }],
  );
});
