// harness — the command line.
//
//   harness [-c | --continue] [--session <id>] [--model <ref>]   the TUI; a new session in the current directory
//   harness hub [--config <f>]                   the user's hub as a service: agents of this user, a unix
//                                                socket, devices over the network when it is on
//   harness hub attach                           stdio to this machine's running hub (ssh runs it)
//   harness hub device|network …                 the devices paired with the hub, its network access
//   harness hub service install|remove|status    the hub as a macOS service (launchd, through Harness.app)
//   harness hub router --config <f>              a machine's router in front of its users' hubs (the Fly
//                                                image): each connection to its hub by its credential
//   harness connect <address>                    another machine's hub (ssh://, a pairing link)
//   harness remote list|remove                   other machines' hubs this client connects to
//   harness browser run [URL]                    this machine's browser
//   harness permissions [request <service>]      Harness.app's macOS permissions, through the hub
//   (every command: commands.ts, `harness --help`; the shell's completions: complete.ts)
//
// The TUI connects to the user's running hub (~/.harness/run/hub.sock), or runs the hub
// itself — agents as its children, the same socket for other clients — while it is open.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { hostname } from "node:os";
import { appWebDir } from "#hub/endpoints/static.ts";
import { startAppWindow } from "#hub/app-window.ts";
import type { Transport } from "#protocol/hub.ts";
import { parseArgs } from "node:util";
import { sessionDirectory } from "./args.ts";
import { HubConnection } from "#client/connection.ts";
import { wsTransport } from "#client/ws-transport.ts";
import { heldHubSecretsRoot, readHubConfig, secretsRootOf } from "#hub/config.ts";
import { AGENT_DIR_ENV, layoutOf } from "#protocol/layout.ts";
import { directEntry } from "#protocol/direct-hosts.ts";
import { PROVIDER_PROXY_ENV } from "#protocol/provider-gate.ts";
import { errorFields } from "#protocol/log.ts";
import { harnessHome, ensureHome } from "#hub/home.ts";
import { HomeBusy, migrateHome, prepareHome } from "#store/home.ts";
import { migrateClient } from "#store/client-layout.ts";
import { magicContextSources } from "#store/magic-context-copy.ts";
import { LayoutTooNew, type LayoutNote } from "#protocol/layouts/sequence.ts";
import { LogFiles } from "#hub/log-files.ts";
import { doctorCommand } from "./doctor.ts";
import { LocalHub, quitQuestion, untilNoHolder, versionProblem } from "#hub/local.ts";
import { Hub } from "#hub/hub.ts";
import { platformPermissions } from "#hub/macos-permissions.ts";
import { networkOf } from "#hub/network.ts";
import { readRouterConfig, startRouter } from "#hub/router.ts";
import { listenUnix, socketAlive, socketPath } from "#hub/endpoints/unix.ts";
import { sshTransport } from "#hub/endpoints/transports.ts";
import { machineIdentity } from "#hub/machine.ts";
import { machineName } from "#protocol/machine.ts";
import { appsCommand, browserAdmin, connect, hubAdmin, permissionsCommand, remoteAdmin, toldOnStderr } from "./admin.ts";
import { helpText } from "./commands.ts";
import { hubService } from "./hub-service.ts";
import { completeCommand, completionScript } from "./complete.ts";
import { mcpBridge } from "./mcp-bridge.ts";
import { claudeBridge } from "./claude-bridge.ts";
import { keysCommand } from "./keys.ts";
import { secretCommand } from "./secret.ts";
import { telegramCommand } from "./telegram.ts";
import { installSystemProxy } from "./system-proxy.ts";
import { canExecUpdate, execUpdate, updateLines } from "./update.ts";
import { updateCommand } from "./update/command.ts";
import { UpdateWatch } from "#hub/update-check.ts";
import { systemClock } from "#protocol/clock.ts";
import { readRemotes, type Remote } from "./remotes.ts";
import { logsCommand } from "./logs.ts";
import { outputCommand } from "./output.ts";
import { LOCAL_HUB, startWindow, type HarnessWindow, type WindowStart } from "./window.ts";
import { viewStoreOf } from "#client/settings/stores.ts";
import { tuiClientStore } from "#tui/client-store.ts";
import { openTuiStore } from "#tui/store-client.ts";
import { installMemoryProbe } from "#tui/memory-probe.ts";

const DEFAULT_HUB = "default";

/** A terminal draws extensions' components (the component bridge). */
const TUI_CAPABILITIES = ["component-bridge" as const];

function harnessVersion(): string {
  const path = process.env.HARNESS_MANIFEST;
  if (path === undefined || path === "") {
    return "dev";
  } else {
    return (JSON.parse(readFileSync(path, "utf8")) as { harness: string }).harness;
  }
}

/**
 * The account the hub tells its clients: the system's, or HARNESS_ACCOUNT's `user@host` (tests of
 * the product: their screens are the same on every machine).
 */
function hubAccount(): { account?: { user: string; hostname: string } } {
  const given = /^([^@\s]+)@(\S+)$/.exec(process.env.HARNESS_ACCOUNT ?? "");
  return given !== null ? { account: { user: given[1] ?? "", hostname: given[2] ?? "" } } : {};
}

/** The machine this window names at hello: its account's (hubAccount), as its own hub names it. */
function windowMachine(): string {
  const { account } = hubAccount();
  return account !== undefined ? machineName(account.user, account.hostname) : machineIdentity();
}

/** A tool of the bundle (its manifest's `bin`). */
function manifestBin(name: string): string | undefined {
  const path = process.env.HARNESS_MANIFEST;
  if (path === undefined || path === "") {
    return undefined;
  } else {
    return (JSON.parse(readFileSync(path, "utf8")) as { bin?: Record<string, string> }).bin?.[name];
  }
}

function piExtensions(): string[] {
  const path = process.env.HARNESS_MANIFEST;
  if (path === undefined || path === "") {
    return [];
  } else {
    return (JSON.parse(readFileSync(path, "utf8")) as { piExtensions?: string[] }).piExtensions ?? [];
  }
}

/**
 * The address of the proxy the configuration sets, credentials inside: the HARNESS_PROVIDER_PROXY
 * line of its `file` (dotenv, a systemd credential), else the hub's HARNESS_PROVIDER_PROXY.
 */
function providerProxyUrl(file: string | undefined): string {
  if (file !== undefined) {
    const text = readFileSync(file, "utf8");
    const line = text.split(/\r?\n/).find((candidate) => candidate.startsWith(`${PROVIDER_PROXY_ENV}=`));
    const url = line?.slice(PROVIDER_PROXY_ENV.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
    if (url === undefined || url === "") {
      throw new Error(`${file}: no ${PROVIDER_PROXY_ENV}=... line`);
    } else {
      return url;
    }
  } else {
    const url = process.env[PROVIDER_PROXY_ENV];
    if (url === undefined || url === "") {
      throw new Error(`the configuration sets the providers' proxy, but neither its file nor ${PROVIDER_PROXY_ENV} gives its address`);
    } else {
      return url;
    }
  }
}

/** The user's hub as a service: its socket, and its network endpoint when it listens. */
async function runHub(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { config: { type: "string" } } });
  const home = harnessHome();
  await openHome(home);
  const path = socketPath(home);
  // a window holds this user's hub: the service waits for it to close (one line, nothing else made
  // or logged meanwhile), never exits to be started again by its supervisor
  if (await socketAlive(path)) {
    process.stderr.write("harness hub: a harness window holds the hub; waiting for it to close\n");
    await untilNoHolder(home);
  } else {
    // nothing listens: the service's own
  }
  const name = DEFAULT_HUB;
  const config = readHubConfig(home, values.config);
  // the proxy's address and its credentials: the hub's own, never its children's (agents, shells, browsers)
  const providerProxy = config.providerProxy !== undefined ? { url: providerProxyUrl(config.providerProxy.file), enabled: config.providerProxy.enabled === true, direct: (config.providerProxy.direct ?? []).map(directEntry) } : undefined;
  delete process.env[PROVIDER_PROXY_ENV];
  const hub = new Hub({
    name,
    dataDir: home,
    harnessVersion: harnessVersion(),
    ...hubAccount(),
    ...(config.server === true ? { agentEnv: { HARNESS_SERVER: "1" } } : {}),
    // the configuration's network access wins over the user's setting (the panel shows it read-only)
    ...(config.network !== undefined ? { network: networkOf({ enabled: true, ...config.network }) } : {}),
    // the configuration's proxy for the agents' providers wins over the user's setting (the panel shows it read-only)
    ...(providerProxy !== undefined ? { providerProxy } : {}),
    // behind the machine's router (several users' hubs): its name, and whether it may sleep
    ...(config.route !== undefined ? { route: config.route } : {}),
    ...(config.idleMarker !== undefined ? { idleMarker: config.idleMarker } : {}),
    // the user's store of secrets: the configuration's root, else the harness home
    secrets: { root: secretsRootOf(home, config) },
    // the machine's macOS permissions, Harness.app's (none on other systems)
    permissions: platformPermissions(),
    // hub_restart: a service exits with a failure code; its supervisor (systemd, s6, launchd) starts it again
    restart: () => stop(EXIT_RESTART),
  });
  const server = await listenUnix(hub, path);
  process.stderr.write(`harness hub: ${path}\n`);
  await hub.network.apply();
  const network = hub.network.status();
  process.stderr.write(network.running ? `harness hub: network on ${hub.network.settings().listen}\n` : network.problem !== undefined ? `harness hub: network off: ${network.problem}\n` : "");
  hub.telemetry.log({ event: "hub_start", network: network.running });

  const stop = async (code: number): Promise<void> => {
    server.close();
    await hub.close();
    process.exit(code);
  };
  process.on("SIGTERM", () => void stop(0));
  process.on("SIGINT", () => void stop(0));
}

/** The machine's router in front of its users' hubs: until it stops, or exits 0 when they all sleep. */
async function runRouter(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { config: { type: "string" } } });
  if (values.config === undefined) {
    throw new Error("usage: harness hub router --config <router.json>");
  } else {
    const router = await startRouter(readRouterConfig(values.config), appWebDir());
    const stop = async (): Promise<void> => {
      await router.close();
      process.exit(0);
    };
    process.on("SIGTERM", () => void stop());
    process.on("SIGINT", () => void stop());
    // its users' hubs are all asleep: the machine goes (the supervisor ends with the router's success)
    await router.asleep;
    await stop();
  }
}

/**
 * `harness hub attach`: this process's stdin and stdout joined to this machine's running hub (ssh
 * runs it for a client elsewhere). It never starts a hub; with none running it says so and fails.
 */
async function attachHub(home: string): Promise<void> {
  const path = socketPath(home);
  if (!(await socketAlive(path))) {
    process.stderr.write(`harness: no hub runs for ${process.env.USER ?? "this user"}@${hostname()} (start the service, or open harness there)\n`);
    process.exit(EXIT_NO_HUB);
  } else {
    const socket = createConnection(path);
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
    socket.on("close", () => process.exit(0));
    socket.on("error", (error) => {
      process.stderr.write(`harness: the hub's socket: ${error.message}\n`);
      process.exit(EXIT_NO_HUB);
    });
    process.stdin.on("end", () => socket.end());
  }
}

/** `harness hub attach` without a running hub. */
const EXIT_NO_HUB = 69;

/** Another machine's hub: over the network with this device's token, or over SSH (never asking: BatchMode). */
async function openRemote(remote: Remote): Promise<HubConnection> {
  const transport = "ssh" in remote ? await sshTransport(remote) : await wsTransport(remote.url);
  return await HubConnection.open(transport, { client: "tui", machine: windowMachine(), ...("ssh" in remote ? {} : { token: remote.token }), capabilities: TUI_CAPABILITIES });
}

/**
 * The home ready for use: the hub's store in this harness's layout (store/home.ts), its directories
 * made, the client's store in its layout (store/client-layout.ts) before anything reads it, its parts
 * ready (`prepareHome`). The steps applied are logged as the hub's and the TUI's.
 */
async function openHome(home: string): Promise<void> {
  const hubLog = new LogFiles(layoutOf(home).log, "hub", { pid: process.pid });
  const clientLog = new LogFiles(layoutOf(home).log, "tui", { pid: process.pid });
  const noteTo = (files: LogFiles) => (note: LayoutNote): void => files.log(note.level, note.event, note.fields);
  // its layout first: the directories this harness makes are this layout's
  try {
    migrateHome(home, { report: toldOnStderr, magicContextFrom: magicContextSources(process.env), note: noteTo(hubLog) });
    ensureHome(home);
    migrateClient(home, { report: toldOnStderr, note: noteTo(clientLog) });
  } catch (error) {
    if (error instanceof LayoutTooNew || error instanceof HomeBusy) {
      refuse(`harness: ${error.message}`);
    } else {
      throw error;
    }
  } finally {
    hubLog.close();
    clientLog.close();
  }
  prepareHome(home);
}

/** A service's exit for hub_restart: a failure, so `Restart=on-failure` starts it again. */
const EXIT_RESTART = 75;

/** Ends a client that cannot use the local hub (another version runs it). */
function refuse(problem: string): never {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
}

/**
 * `harness app`: the app's web build in a window of the bundled browser (an app window: no tabs,
 * no address bar), served on 127.0.0.1 with a token only this window has, connected to this user's
 * hub. Closing the window ends it; a hub inside this process stops its agents with it.
 */
async function runApp(): Promise<void> {
  const home = harnessHome();
  await openHome(home);
  process.env[AGENT_DIR_ENV] = layoutOf(home).agent;
  const staticDir = appWebDir();
  const browser = process.env.HARNESS_BROWSER ?? manifestBin("browser");
  if (staticDir === undefined) {
    process.stderr.write("harness app: this bundle has no web build of the app (share/harness/app-web)\n");
    process.exit(1);
  } else if (browser === undefined) {
    process.stderr.write("harness app: no browser (the bundle's, or HARNESS_BROWSER)\n");
    process.exit(1);
  } else {
    const local = new LocalHub({
      home,
      name: DEFAULT_HUB,
      harnessVersion: harnessVersion(),
      hub: { ...hubAccount(), secrets: { root: heldHubSecretsRoot(home) } },
      // the hub failed: this process ends, its agents and terminals with it (local.ts)
      onLost: (reason) => {
        process.stderr.write(`harness app: the hub this window held failed (${reason})\n`);
        process.exit(1);
      },
    });
    // the hub this window would use: another version's is refused before the window opens
    const probe = await HubConnection.open(await local.transport(), { client: "app", machine: windowMachine(), capabilities: [] });
    const problem = probe.welcome !== undefined ? versionProblem(harnessVersion(), probe.welcome) : undefined;
    probe.close();
    if (problem !== undefined) {
      refuse(problem);
    } else {
      // this version's hub
    }
    const app = await startAppWindow({ staticDir, open: () => local.transport() });
    const profile = mkdtempSync(join(tmpdir(), "harness-app-"));
    const window = spawn(browser, [`--app=${app.url}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--class=harness", "--window-size=1400,900"], { stdio: "ignore" });
    const end = async (code: number): Promise<void> => {
      app.close();
      await local.close();
      rmSync(profile, { recursive: true, force: true });
      process.exit(code);
    };
    window.on("exit", () => void end(0));
    window.on("error", (error) => {
      process.stderr.write(`harness app: ${error.message}\n`);
      void end(1);
    });
    process.on("SIGTERM", () => window.kill());
    process.on("SIGINT", () => window.kill());
  }
}

async function runTui(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { continue: { type: "boolean", short: "c" }, session: { type: "string" }, model: { type: "string", short: "m" } },
  });
  const home = harnessHome();
  await openHome(home);
  const cwd = sessionDirectory(positionals);
  // the library's theme loader finds custom themes under its directory: ~/.harness/agent/themes
  const agentDir = layoutOf(home).agent;
  process.env[AGENT_DIR_ENV] = agentDir;

  // the local node: another window's or a service's under the socket, or held in this process
  let window: HarnessWindow | undefined;
  const local = new LocalHub({
    home,
    name: DEFAULT_HUB,
    harnessVersion: harnessVersion(),
    hub: { ...hubAccount(), secrets: { root: heldHubSecretsRoot(home) } },
    // the hub failed: this process ends, its agents and terminals with it (local.ts)
    onLost: (reason) => void lost(reason),
  });
  let last: { host: string; pid: number } | undefined;
  let interrupted = 0;
  const open = async (): Promise<HubConnection> => {
    const connection = await HubConnection.open(await local.transport(), { client: "tui", machine: windowMachine(), capabilities: TUI_CAPABILITIES });
    const welcome = connection.welcome;
    if (welcome === undefined) {
      throw new Error("the node did not welcome this client");
    } else {
      local.observe(welcome.host);
      const problem = versionProblem(harnessVersion(), welcome);
      if (problem !== undefined) {
        window?.app.stop();
        refuse(problem);
      } else if (last !== undefined && last.host === "client" && last.pid !== welcome.pid && window !== undefined) {
        window.workbench.notify("info", `hub ${welcome.hub} moved to ${local.holds ? "this window" : "another window"}; ${interrupted} sessions were interrupted`);
      } else {
        // the first connection, or the same hub again
      }
      last = { host: welcome.host, pid: welcome.pid };
      // before the client model drops the hub's agents: how many were working when it went away
      connection.onClose(() => {
        interrupted = [...(window?.client.agents.values() ?? [])].filter((agent) => agent.hub === LOCAL_HUB && agent.summary.status !== "idle").length;
      });
      return connection;
    }
  };

  // the window's own bundle: what is new for it, asked at start and every hour (its hub asks of its
  // own); an update of the configuration is the hub's (hub/updates.ts), applied in this terminal
  let applyUpdate: ((what: "switch" | "rollback") => Promise<void>) | undefined;
  const manifestPath = process.env.HARNESS_MANIFEST;
  const bundled = manifestPath !== undefined && manifestPath !== "" ? manifestPath : undefined;
  const updates = new UpdateWatch({
    revision: harnessVersion(),
    manifest: bundled,
    env: process.env,
    fetch,
    clock: systemClock,
    changed: () => window?.client.changed(),
    log: (event) => window?.client.log.info(event.event, { state: event.state, installed: event.installed, ...(event.commits !== undefined ? { commits: event.commits } : {}), ...(event.reason !== undefined ? { reason: event.reason } : {}) }),
  });
  const lost = async (reason: string): Promise<void> => {
    window?.app.stop();
    window?.client.log.error("hub_worker_exit", { reason });
    await window?.log.flush();
    process.stderr.write(`harness: the hub this window held failed (${reason}); start harness again\n`);
    process.exit(1);
  };
  // a window that holds the hub stops it with it: asked first when agents work or other windows use it
  const quit = async (confirmed: boolean): Promise<void> => {
    const activity = await local.activity();
    // the hub counts this window's own connection among its clients
    const question = quitQuestion(activity !== undefined ? { running: activity.running, otherClients: Math.max(0, activity.otherClients - 1) } : undefined);
    if (window === undefined) {
      process.exit(0); // quit before the window was up
    } else if (!confirmed && question !== undefined) {
      window.workbench.confirm(question, "Quit", () => quit(true));
    } else {
      await window.app.keepWindow();
      window.app.stop();
      window.client.log.info("quit");
      await window.log.flush();
      window.client.dispose();
      // the database closed by its thread, its log checkpointed
      await window.client.store.close();
      await local.close();
      process.exit(0);
    }
  };
  // the terminal goes to `harness update <what>`, then to harness again (the new one when it switched)
  applyUpdate = async (what) => {
    if (window !== undefined) {
      await window.app.keepWindow();
      window.app.stop();
      window.client.log.info("update_exec", { what });
      await window.log.flush();
      window.client.dispose();
      await window.client.store.close();
      await local.close();
      execUpdate(what);
    } else {
      // no window yet: nothing asked it
    }
  };

  // What this start opens: the session asked for; the latest of this directory; a new one in the
  // directory given; else the window as it was, or choosing a new session's folder without tabs.
  // the window's own files (its settings, its view, its hubs), one store
  const store = tuiClientStore(home);
  const start: WindowStart =
    values.session !== undefined ? { kind: "session", id: values.session } : values.continue === true ? { kind: "continue" } : positionals.length > 0 ? { kind: "new" } : { kind: "as-left" };
  window = await startWindow({
    home,
    cwd,
    version: harnessVersion(),
    connectLocal: open,
    remotes: readRemotes(home, toldOnStderr),
    connectRemote: openRemote,
    start,
    ...(values.model !== undefined ? { model: values.model } : {}),
    store,
    sessions: openTuiStore(home),
    extensions: piExtensions(),
    holdsHome: () => local.holds,
    update: {
      lines: () => updateLines(updates.state, updates.installed, Date.now()),
      news: () => updates.news(),
      ...(canExecUpdate() ? { apply: { hub: LOCAL_HUB, run: (what: "switch" | "rollback") => applyUpdate?.(what) ?? Promise.resolve() } } : {}),
    },
    viewStore: viewStoreOf(store),
    ownLog: true,
    onQuit: () => void quit(false),
    onProblem: (message) => process.stderr.write(`${message}\n`),
  });
  const started = window;
  process.on("uncaughtException", (error) => {
    started.client.log.error("uncaught", errorFields(error));
    void started.log.flush().finally(() => {
      process.stderr.write(`harness: ${error.stack ?? error.message}\n`);
      process.exit(1);
    });
  });
  await window.app.loadCompletions().catch(() => undefined);
  process.on("SIGTERM", () => void quit(true));
  // a test's measure of this window and the hub it holds (HARNESS_MEMORY_PROBE)
  installMemoryProbe(
    () => local.memory(),
    (data) => process.stdout.write(data),
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  // every request of this process goes as the system says (its proxy, else straight)
  installSystemProxy();
  switch (command) {
    case "hub":
      if (rest[0] === "device" || rest[0] === "network" || rest[0] === "proxy" || rest[0] === "agents") {
        await hubAdmin(harnessHome(), rest);
      } else if (rest[0] === "attach") {
        await attachHub(harnessHome());
      } else if (rest[0] === "router") {
        await runRouter(rest.slice(1));
      } else if (rest[0] === "service") {
        await hubService(harnessHome(), rest.slice(1));
      } else {
        await runHub(rest);
      }
      break;
    case "connect":
      await openHome(harnessHome());
      await connect(harnessHome(), rest);
      break;
    case "remote":
      await openHome(harnessHome());
      await remoteAdmin(harnessHome(), rest);
      break;
    case "permissions":
      await permissionsCommand(harnessHome(), rest);
      break;
    case "app":
      await runApp();
      break;
    case "logs":
      await openHome(harnessHome());
      await logsCommand(harnessHome(), rest);
      break;
    case "output":
      // read-only: the stores of output are their agents' to write, the home's to open
      await outputCommand(harnessHome(), rest);
      break;
    case "claude-bridge":
      await claudeBridge(rest[0]);
      break;
    case "keys":
      await keysCommand(harnessHome(), rest);
      break;
    case "secret":
      await openHome(harnessHome());
      await secretCommand(harnessHome(), rest);
      break;
    case "telegram":
      await openHome(harnessHome());
      await telegramCommand(harnessHome(), rest, { machine: windowMachine });
      break;
    case "browser":
      await browserAdmin(harnessHome(), rest);
      break;
    case "mcp":
      if (rest[0] === "bridge") {
        mcpBridge(rest[1], rest[2]);
      } else {
        throw new Error("usage: harness mcp bridge <machine> <server>");
      }
      break;
    case "completions":
      process.stdout.write(completionScript(rest[0] ?? ""));
      break;
    case "__complete":
      await completeCommand(rest);
      break;
    case "__apps":
      // the home first: the signing lives in it (macos/)
      await openHome(harnessHome());
      await appsCommand(harnessHome());
      break;
    case "doctor":
      await doctorCommand(harnessHome(), rest);
      break;
    case "diagram": {
      // loaded for this command alone: mermaid and resvg stay out of the window's process
      const { diagramCommand, processIo } = await import("./diagram.ts");
      process.exitCode = await diagramCommand(rest, processIo());
      break;
    }
    case "banner": {
      // loaded for this command alone
      const { bannerCommand } = await import("./banner.ts");
      await bannerCommand(rest);
      break;
    }
    case "update":
      await updateCommand(harnessHome(), rest, harnessVersion());
      break;
    case "--version":
    case "-v":
      process.stdout.write(`${harnessVersion()}\n`);
      break;
    case "--help":
    case "-h":
      process.stdout.write(helpText());
      break;
    default:
      await runTui(process.argv.slice(2));
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`harness: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
