// A sign-in on another machine's hub: its link opens in this machine's browser, and the browser's
// way back — to a loopback port of the hub's machine — comes through the window (callback_relay).
// The stands share this machine: the far hub's sign-in listens on its port itself, so the window
// listens on any free one and the test's browser goes there (TuiDriver callbackPort "any"); "same"
// is a window whose port is taken, as when this machine runs something on it.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { startOAuthMcpServer, type OAuthMcpServer } from "#testkit/fakes/mcp-oauth.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";

const stands: Stand[] = [];
const drivers: TuiDriver[] = [];
const servers: OAuthMcpServer[] = [];
after(async () => {
  for (const driver of drivers) {
    driver.stop();
  }
  for (const server of servers) {
    await server.close();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** A window on `local` with `far` as another machine's hub, and an MCP server asking for OAuth known to both. */
async function setUp(callbackPort: "any" | "same"): Promise<{ local: Stand; far: Stand; tui: TuiDriver; server: OAuthMcpServer }> {
  const server = await startOAuthMcpServer();
  servers.push(server);
  const local = await createStand();
  const far = await createStand({ name: "far" });
  stands.push(local, far);
  for (const stand of [local, far]) {
    writeFileSync(join(stand.layout.agent, "mcp.json"), JSON.stringify({ mcpServers: { oauth: { url: server.url } } }));
  }
  // a TUI's connections: it draws extensions' components (the sign-in's)
  const open = (stand: Stand): Promise<HubConnection> => HubConnection.open(inProcessTransport(stand.hub), { client: "tui", capabilities: ["component-bridge"] });
  const tui = await TuiDriver.start(() => open(local), {
    cwd: local.project,
    remotes: [{ name: "far", ssh: "far.example" }],
    connectRemote: () => open(far),
    callbackPort,
  });
  drivers.push(tui);
  await until(() => tui.client.hubs.get("far")?.state === "online", "far online");
  return { local, far, tui, server };
}

/** `/mcp login oauth` in a new session on `hub`: the sign-in's link, opened in the operator's browser. */
async function signIn(tui: TuiDriver, hub: string, cwd: string): Promise<string> {
  await tui.workbench.newTab(hub, cwd);
  const before = tui.opened.length;
  await tui.type("/mcp login oauth");
  await tui.submit();
  await tui.waitForText(() => tui.opened.length === before + 1);
  const link = tui.opened.at(-1) ?? "";
  assert.match(link, /\/authorize\?/);
  return link;
}

/** The browser follows the link: the authorization server sends it back to the sign-in's loopback address. */
async function authorize(link: string): Promise<URL> {
  const answer = await watched(fetch(link, { redirect: "manual" }), "the authorize page");
  assert.equal(answer.status, 302);
  return new URL(answer.headers.get("location") ?? "");
}

test("a sign-in on another machine's hub: the browser's way back reaches it through the window", async () => {
  const { far, tui, server } = await setUp("any");
  const link = await signIn(tui, "far", far.project);
  await until(() => tui.screen().relays.length === 1, "the window passes the way back on");
  const back = await authorize(link);
  assert.equal(tui.screen().relays[0]?.port, Number(back.port), "the way back's port is the link's redirect_uri's");

  // this machine's browser comes back to the window's listener (here: on another port of this machine)
  const ports = await tui.app.callbackPorts();
  const listening = ports.get(Number(back.port));
  assert.ok(listening !== undefined, "the window listens for the way back");
  const browser = new URL(back);
  browser.port = String(listening);
  const page = await watched(fetch(browser), "the way back through the window");
  assert.equal(page.status, 200, await page.text());

  // the far hub's sign-in took it: the server is called with its token; the way back is over
  await until(() => server.signedIn(), "the MCP server called with the issued token");
  await until(() => tui.screen().relays.length === 0, "the way back ends with its answer");
  await until(() => readLogs(far.layout.log, { sources: ["hub"] }).some((record) => record.event === "callback_relayed" && record.status === 200 && !String(record.path).includes("?")), "the hub logs the relayed request without its query");
});

test("a sign-in on this machine's own hub: nothing is passed on, the browser reaches its listener", async () => {
  const { local, tui, server } = await setUp("any");
  const link = await signIn(tui, tui.client.home ?? "", local.project);
  assert.equal(tui.screen().relays.length, 0, "no way back to pass on");
  const back = await authorize(link);
  const page = await watched(fetch(back), "the way back to the hub's own listener");
  assert.equal(page.status, 200, await page.text());
  await until(() => server.signedIn(), "the MCP server called with the issued token");
});

test("the way back's port is busy on this machine: the window says so, the sign-in takes the pasted address", async () => {
  const { far, tui, server } = await setUp("same");
  const link = await signIn(tui, "far", far.project);
  // the far hub's sign-in holds the port on this shared machine: the window cannot listen there
  await tui.waitForText((text) => /port \d+ is busy on this machine: paste the address the browser ends on/.test(text));
  assert.equal(tui.screen().relays.length, 0, "the way back is dropped");
  const back = await authorize(link);
  await tui.waitForText((text) => tui.screen().zones.editor.kind === "component" && text.includes("paste the URL"));
  await tui.type(back.toString());
  await tui.press("\r");
  await until(() => server.signedIn(), "the MCP server called with the issued token");
});
