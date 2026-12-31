// The command line of the hub and of a client's hubs:
//   harness hub device add|list|rename|revoke   the devices paired with this machine's hub
//   harness hub agents                          its agents, and whether they work (a restart stops them)
//   harness hub network [on|off] [--listen h:p] [--proxy|--no-proxy] [--url U]   its network access
//   harness hub proxy [on|off] [--url U | --stdin]   its agents' way to their providers (an address
//                                                     with credentials only from stdin)
//   harness hub proxy browser [on|off]          the machine's browser the same way
//   harness hub proxy webrtc [on|off]           its calls too (off: they show this machine's address)
//   harness hub proxy direct [list|add|remove] <host>   what goes past it
//   harness connect <ssh://[user@]host[:port] | https://hub/#pair=<code> | https://hub>   another hub
//   harness remote list|remove <name>           the hubs this client connects to
//   harness browser run [URL]                   this machine's browser (its hub's browser host)
//   harness browser default                     it as the system's web browser
//   harness browser import [--from DIR]         the system's browser's data carried into it
// The hub's commands go to the running hub (they act at once: a revoked device is disconnected);
// secrets are printed once, never stored in clear.

import { homedir, hostname } from "node:os";
import { parseArgs } from "node:util";
import { HubConnection } from "#client/connection.ts";
import { PAIRING_TTL_MS } from "#hub/auth.ts";
import { socketAlive, socketPath } from "#hub/endpoints/unix.ts";
import { sshTransport, unixTransport } from "#hub/endpoints/transports.ts";
import { machineIdentity } from "#hub/machine.ts";
import type { AgentInfo, HubStatus, PermissionState } from "#protocol/hub.ts";
import { permissionLabel } from "#protocol/permissions.ts";
import { providerProxyState } from "#client/workbench/hub-section.ts";
import { problemText, type DocumentProblem } from "#protocol/documents/document.ts";
import { browserAppPlace, ensureApps, makeDefaultBrowser, missingHarnessApp } from "#hub/apps.ts";
import { importBrowser, importPlace } from "#hub/browser-import.ts";
import { frontThroughHolder } from "#extension/browser/holder.ts";
import { holderPlace } from "#extension/browser/holder-place.ts";
import { layoutOf } from "#protocol/layout.ts";
import { hasCredentials } from "#protocol/provider-gate.ts";
import { existsSync } from "node:fs";
import { addRemote, readRemotes, updateRemotes } from "./remotes.ts";
import { secretsStep } from "./secret.ts";
import { serviceLauncherStale } from "./hub-service.ts";

/** A problem of a file a command reads: the command's error output. */
export function toldOnStderr(problem: DocumentProblem): void {
  process.stderr.write(`harness: ${problemText(problem)}\n`);
}

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function usage(text: string): never {
  throw new Error(`usage: ${text}`);
}

async function readLine(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    if (String(chunk).includes("\n")) {
      break;
    } else {
      // keep reading the line
    }
  }
  return Buffer.concat(chunks).toString("utf8").split("\n")[0]?.trim() ?? "";
}

/** A pairing code exchanged at the hub (POST /pair) for this device's token; `name`: this device's. */
export async function redeemPairing(url: string, code: string, name?: string): Promise<{ device: string; token: string }> {
  const response = await fetch(`${url.replace(/^ws/, "http").replace(/\/$/, "")}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, ...(name !== undefined ? { name } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.json()) as { device: string; token: string } | { error: { message: string } };
  if ("error" in body) {
    throw new Error(body.error.message);
  } else {
    return body;
  }
}

/** A QR code in the terminal: two modules per character (half blocks). */
export async function qrTerminal(text: string): Promise<string> {
  // a CommonJS package: its module.exports, the one export a bundle's chunk gives it too
  const qrcode = (await import("qrcode")).default;
  return qrcode.toString(text, { type: "terminal", small: true });
}

/** The running hub of this machine, for its commands. */
export async function localHub(home: string): Promise<HubConnection> {
  const path = socketPath(home);
  if (!(await socketAlive(path))) {
    throw new Error(`no hub runs for ${process.env.USER ?? "this user"}@${hostname()} (start the service, or open harness)`);
  } else {
    return await HubConnection.open(await unixTransport(path), { client: "cli", machine: machineIdentity() });
  }
}

/**
 * `harness browser run [URL]`: this machine's browser opened, or brought to the front; a link opened
 * in it in front. Through its running hub (never started here); without one, the browser its holder
 * keeps running is reached directly (browser/holder.ts), and a closed one waits for a hub.
 * `harness browser default`: it as the system's web browser (hub/apps.ts); the system's
 * browser's data carried into it first, while it has none.
 * `harness browser import [--from DIR]`: that carrying alone (hub/browser-import.ts).
 */
export async function browserAdmin(home: string, args: string[]): Promise<void> {
  const [action, ...rest] = args;
  const { values, positionals } = parseArgs({ args: rest, options: { from: { type: "string" } }, allowPositionals: true, strict: true });
  const profile = layoutOf(home).browserProfile;
  if (action === "default" && positionals.length === 0 && values.from === undefined) {
    const imported = existsSync(profile) ? undefined : await importBrowser(importPlace(profile));
    if (imported?.outcome === "refused") {
      throw new Error(`${imported.text} (the default is left as it is)`);
    } else {
      if (imported?.outcome === "imported") {
        print(imported.text);
      } else {
        // harness's browser has its data, or there are none to carry
      }
      const asked = await makeDefaultBrowser(browserAppPlace());
      if (asked.ok) {
        print(asked.text);
      } else {
        throw new Error(asked.text);
      }
    }
  } else if (action === "import" && positionals.length === 0 && existsSync(holderPlace(home).socket)) {
    throw new Error("the browser is open: quit it first, then import (its profile is written while it runs)");
  } else if (action === "import" && positionals.length === 0) {
    const imported = await importBrowser(importPlace(profile), values.from);
    if (imported.outcome === "imported") {
      print(imported.text);
    } else {
      throw new Error(imported.text);
    }
  } else if (action === "run" && positionals.length <= 1 && values.from === undefined) {
    const url = positionals[0];
    if (await socketAlive(socketPath(home))) {
      const hub = await localHub(home);
      try {
        await hub.request("browser_open", url !== undefined ? { url } : {});
      } finally {
        hub.close();
      }
    } else if (await frontThroughHolder(home, url)) {
      // the browser outlived its hub: reached directly
    } else {
      throw new Error("the harness hub is not running and the browser is closed (start the service, or open harness)");
    }
    print(url !== undefined ? `opened ${url}` : "the browser is open");
  } else {
    usage("harness browser run [URL] | harness browser default | harness browser import [--from DIR]");
  }
}

/**
 * `harness __apps` (an install, harness-setup): harness's signing (macOS), the Harness app and the
 * system's browser of harness placed among the system's apps and current, the app's kitty
 * configuration linked (hub/apps.ts), as the hub does at its start; a line each step, a failure the
 * command's. Its last step, whatever the chain came to: the user's store of secrets made ready
 * (secret.ts).
 */
export async function appsCommand(home: string): Promise<void> {
  try {
    await placeApps();
  } finally {
    await secretsStep(home);
  }
}

async function placeApps(): Promise<void> {
  const place = browserAppPlace();
  // macOS: a harness without its bundle's Harness.app is a failure, never a silent "none"; the browser is placed all the same
  const missing = missingHarnessApp(place);
  const outcomes = await ensureApps(place);
  const failed: string[] = missing !== undefined ? [`Harness: ${missing}`] : [];
  for (const [step, outcome] of [
    ["Harness signing", outcomes.signing],
    ["Harness", outcomes.harness],
    ["Harness Browser", outcomes.browser],
    ["Harness kitty configuration", outcomes.kittyConfig],
  ] as const) {
    if (typeof outcome === "object") {
      failed.push(`${step}: ${outcome.failed}`);
    } else if (outcome === "none") {
      // not on this platform (a bundle without its Harness app is failed above)
    } else if (outcome === "skipped") {
      print(`${step}: skipped (an earlier step failed)`);
    } else if (step === "Harness" && outcome === "refreshed") {
      print(`${step}: refreshed — windows and the hub service started from the earlier copy have no permissions until they are opened again`);
    } else {
      print(`${step}: ${outcome}`);
    }
  }
  if (place.platform === "darwin" && serviceLauncherStale(place.home)) {
    print("Harness: the hub's service names an old launcher: run harness hub service install again");
  } else {
    // no service of harness's own, or it names this launcher
  }
  if (failed.length > 0) {
    throw new Error(failed.join("\n"));
  } else {
    // every app placed and current
  }
}

function printStatus(status: HubStatus): void {
  const { network } = status;
  const state = !network.enabled ? "off" : network.running ? "on" : `not running: ${network.problem ?? "starting"}`;
  print(`network: ${state} — listen ${network.listen}${network.proxy ? " behind a proxy" : ""}${network.url !== undefined ? `, ${network.url}` : ""}${network.source === "service" ? " (set by the service)" : ""}`);
  for (const device of status.devices) {
    const seen = device.lastSeen !== undefined ? `last ${new Date(device.lastSeen).toISOString()}${device.address !== undefined ? ` from ${device.address}` : ""}` : "never connected";
    print(`device ${device.name}\tpaired ${new Date(device.created).toISOString()}\t${device.connected ? "connected" : seen}`);
  }
}

function printProviderProxy(status: HubStatus): void {
  const proxy = status.providerProxy;
  const state = providerProxyState(proxy);
  print(`providers through a proxy: ${proxy.enabled ? "on" : "off"}${state !== "" ? ` · ${state}` : ""}${proxy.url !== undefined ? ` — ${proxy.url}` : ""}${proxy.source === "service" ? " (set by the system)" : ""}`);
}

/**
 * `harness permissions`: Harness.app's macOS permissions as this machine's running hub checks them
 * again, a line each (permission, state, why); `harness permissions request <service> [target]`:
 * one asked for there, then its line.
 */
export async function permissionsCommand(home: string, args: string[]): Promise<void> {
  const [action, service, target, ...rest] = args;
  if (action !== undefined && (action !== "request" || service === undefined || rest.length > 0)) {
    usage("harness permissions [request <service> [target]]");
  } else {
    const hub = await localHub(home);
    try {
      const status =
        action === undefined ? await hub.request("permissions_check", {}) : await hub.request("permissions_request", { service, ...(target !== undefined ? { target } : {}) });
      const shown = (status.permissions ?? []).filter((permission) => action === undefined || (permission.service === service && permission.target === target));
      if (status.permissions === undefined) {
        print("the hub's machine is not macOS: it has no permissions to show");
      } else {
        printPermissions(shown);
      }
    } finally {
      hub.close();
    }
  }
}

/** Permissions as a table: their names, states and reasons in columns. */
function printPermissions(permissions: readonly PermissionState[]): void {
  const rows = permissions.map((permission) => [permissionLabel(permission), permission.state.replace("-", " "), permission.reason ?? ""]);
  const widths = [0, 1].map((column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
  for (const [label = "", state = "", reason = ""] of rows) {
    print(`${label.padEnd(widths[0] ?? 0)}  ${reason !== "" ? `${state.padEnd(widths[1] ?? 0)}  ${reason}` : state}`);
  }
}

/** What goes past the providers' proxy: the lists, and what does without one. */
function printDirect({ providerProxy }: HubStatus): void {
  for (const host of providerProxy.directBySystem ?? []) {
    print(`${host}\tset by the system`);
  }
  for (const host of providerProxy.direct ?? []) {
    print(host);
  }
  print("loopback and private networks always go past the providers' proxy");
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Whether an agent works: a run, an open question to the operator, or a task of its running. A restart would stop it. */
function working(agent: AgentInfo): boolean {
  return agent.summary.status === "running" || agent.summary.status === "waiting" || agent.summary.tasks.running > 0;
}

/** The hub's agents as lines (state, tasks, directory, title, subagent, session) and a last line counting those that work. */
export function agentRows(agents: AgentInfo[], home: string): string[] {
  const at = (cwd: string): string => (home !== "" && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd);
  const rows = agents.map((agent) => {
    const title = agent.name ?? agent.summary.title;
    const subagent = agent.subagent !== undefined ? `subagent @${agent.subagent.name}${agent.subagent.background ? ", background" : ""}` : "";
    return [agent.summary.status.padEnd(8), `tasks ${agent.summary.tasks.running}`, at(agent.cwd), title, subagent, agent.sessionId].filter((part) => part !== "").join("  ");
  });
  const busy = agents.filter(working).length;
  return [...rows, `${agents.length} ${agents.length === 1 ? "agent" : "agents"}, ${busy} working`];
}

/** `stdin`: the whole of what comes on stdin (a test gives its own). */
export async function hubAdmin(home: string, args: string[], stdin: () => Promise<string> = readStdin): Promise<void> {
  const [subject, verb, ...rest] = args;
  const lists = subject === "proxy" && (verb === "direct" || verb === "browser" || verb === "webrtc");
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: lists,
    options: {
      name: { type: "string" },
      to: { type: "string" },
      listen: { type: "string" },
      proxy: { type: "boolean" },
      "no-proxy": { type: "boolean" },
      url: { type: "string" },
      stdin: { type: "boolean" },
    },
  });
  const hub = await localHub(home);
  try {
    switch (`${subject ?? ""} ${verb ?? ""}`.trim()) {
      case "device add": {
        const pairing = await hub.request("device_pair", values.name !== undefined ? { name: values.name } : {});
        print(`a pairing code, once and for ${PAIRING_TTL_MS / 60_000} minutes:\n  ${pairing.code}`);
        if (pairing.link !== undefined) {
          // a browser, the app's camera, or `harness connect <link>` on another machine
          print(`the link (open it, scan it, or harness connect it): ${pairing.link}`);
          print(await qrTerminal(pairing.link));
        } else {
          print("the hub has no address for links yet: harness hub network --url <its address>; meanwhile harness connect <its address> and type the code");
        }
        break;
      }
      case "device list":
        printStatus(await hub.request("hub_status", {}));
        break;
      case "agents": {
        const { agents } = await hub.request("agents_list", {});
        print(agentRows(agents, homedir()).join("\n"));
        break;
      }
      case "device rename":
        await hub.request("device_rename", { name: values.name ?? usage("harness hub device rename --name <device> --to <name>"), to: values.to ?? usage("harness hub device rename --name <device> --to <name>") });
        print("renamed");
        break;
      case "device revoke":
        await hub.request("device_revoke", { name: values.name ?? usage("harness hub device revoke --name <device>") });
        print("revoked: its connections are closed");
        break;
      case "network":
      case "network on":
      case "network off": {
        const change = {
          ...(verb === "on" ? { enabled: true } : verb === "off" ? { enabled: false } : {}),
          ...(values.listen !== undefined ? { listen: values.listen } : {}),
          ...(values.proxy === true ? { proxy: true } : values["no-proxy"] === true ? { proxy: false } : {}),
          ...(values.url !== undefined ? { url: values.url } : {}),
        };
        printStatus(Object.keys(change).length > 0 ? await hub.request("hub_network_set", change) : await hub.request("hub_status", {}));
        break;
      }
      case "proxy":
      case "proxy on":
      case "proxy off": {
        // credentials only from stdin: never an argument (the process list) nor a line of the shell's history
        if (values.url !== undefined && hasCredentials(values.url)) {
          throw new Error(`a proxy with a password or token goes through --stdin: printf '%s' "$ADDRESS" | harness hub proxy on --stdin`);
        } else if (values.url !== undefined && values.stdin === true) {
          usage("harness hub proxy [on|off] [--url U | --stdin]: one address, from --url or from stdin");
        } else {
          // one way of giving the address, checked above
        }
        const url = values.stdin === true ? (await stdin()).trim() : values.url;
        const change = {
          ...(verb === "on" ? { enabled: true } : verb === "off" ? { enabled: false } : {}),
          ...(url !== undefined ? { url } : {}),
        };
        printProviderProxy(Object.keys(change).length > 0 ? await hub.request("hub_provider_proxy_set", change) : await hub.request("hub_status", {}));
        break;
      }
      case "proxy browser": {
        const [state] = positionals;
        if (positionals.length > 1 || (state !== undefined && state !== "on" && state !== "off")) {
          usage("harness hub proxy browser [on | off]");
        } else {
          const { providerProxy } = state === undefined ? await hub.request("hub_status", {}) : await hub.request("hub_provider_proxy_set", { browser: state === "on" });
          const on = providerProxy.browser === true;
          const running = providerProxy.browserState;
          const told = [
            ...(running !== undefined && !running.configured ? ["its proxy has no way yet: it refuses"] : []),
            ...(running?.failure !== undefined ? [`failing: ${running.failure.code}`] : []),
            ...(running?.controlledElsewhere !== undefined ? [`its proxy setting is held elsewhere: ${running.controlledElsewhere}`] : []),
            ...(running?.override === true ? ["chosen in the browser while no hub ran"] : []),
          ];
          print([`the browser through the proxy: ${on ? "on" : "off"}`, ...told].join(" · "));
        }
        break;
      }
      case "proxy webrtc": {
        const [state] = positionals;
        if (positionals.length > 1 || (state !== undefined && state !== "on" && state !== "off")) {
          usage("harness hub proxy webrtc [on | off]");
        } else {
          const { providerProxy } = state === undefined ? await hub.request("hub_status", {}) : await hub.request("hub_provider_proxy_set", { webrtc: state === "on" });
          print(`the browser's calls through the proxy: ${providerProxy.webrtc ? "on" : "off · they show this machine's address"}`);
        }
        break;
      }
      case "proxy direct": {
        const [action = "list", host] = positionals;
        if ((action === "add" || action === "remove") && host !== undefined && positionals.length === 2) {
          printDirect(await hub.request("hub_provider_proxy_set", { direct: action === "add" ? { add: host } : { remove: host } }));
        } else if (action === "list" && positionals.length <= 1) {
          printDirect(await hub.request("hub_status", {}));
        } else {
          usage("harness hub proxy direct [list | add <host> | remove <host>]: a name, *.name (its subdomains), an address or a network");
        }
        break;
      }
      default:
        usage(
          "harness hub device add|list|rename|revoke, harness hub agents, harness hub network [on|off] [--listen h:p] [--proxy|--no-proxy] [--url U], harness hub proxy [on|off] [--url U | --stdin], harness hub proxy browser [on|off], harness hub proxy webrtc [on|off], harness hub proxy direct [list | add <host> | remove <host>]",
        );
    }
  } finally {
    hub.close();
  }
}

/**
 * `harness connect <address>`: another machine's hub, kept in remotes.json.
 * - ssh://[user@]host[:port]: run in a terminal (ssh may ask once for a host key or a passphrase);
 *   the hub there must be running; `--command`: the harness there when it is not on ssh's PATH;
 * - https://hub/#pair=<code> (a pairing link), or https://hub and the code typed: this device is
 *   paired and keeps its token.
 */
export async function connect(home: string, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { name: { type: "string" }, command: { type: "string" } } });
  const address = positionals[0] ?? usage("harness connect <ssh://[user@]host[:port] | https://hub/#pair=<code> | https://hub> [--name N] [--command C]");
  const url = new URL(address);
  if (url.protocol === "ssh:") {
    const ssh = `${url.username !== "" ? `${decodeURIComponent(url.username)}@` : ""}${url.hostname}${url.port !== "" ? `:${url.port}` : ""}`;
    const target = { ssh, ...(values.command !== undefined ? { command: values.command } : {}) };
    const connection = await HubConnection.open(await sshTransport(target, true), { client: "cli", machine: machineIdentity() });
    const name = values.name ?? url.hostname;
    connection.close();
    addRemote(home, toldOnStderr, { name, ...target });
    print(`hub ${name} added: ${ssh} over SSH (harness ${connection.welcome?.harness ?? "?"} there)`);
  } else if (url.protocol === "https:" || url.protocol === "http:") {
    const fragment = new URLSearchParams(url.hash.slice(1));
    const code = fragment.get("pair") ?? process.env.HARNESS_PAIRING_CODE ?? (await readLine(`pairing code for ${url.host} (the panel's HUB tab, add device): `));
    if (code === "") {
      throw new Error("no pairing code given");
    } else {
      const base = `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}`;
      const { device, token } = await redeemPairing(base, code, hostname());
      const name = values.name ?? url.hostname;
      addRemote(home, toldOnStderr, { name, url: base, token });
      print(`hub ${name} added: this device is ${device} there`);
    }
  } else {
    usage("harness connect <ssh://[user@]host[:port] | https://hub/#pair=<code> | https://hub>");
  }
}

export async function remoteAdmin(home: string, args: string[]): Promise<void> {
  const [verb, name] = args;
  const remotes = readRemotes(home, toldOnStderr);
  switch (verb) {
    case "remove":
      updateRemotes(home, toldOnStderr, (current) => current.filter((remote) => remote.name !== name));
      print(`remote ${name ?? ""} removed`);
      break;
    case "list":
      for (const remote of remotes) {
        print(`${remote.name}\t${"ssh" in remote ? `ssh://${remote.ssh}` : remote.url}`);
      }
      break;
    default:
      usage("harness remote list|remove <name> (harness connect adds one)");
  }
}
