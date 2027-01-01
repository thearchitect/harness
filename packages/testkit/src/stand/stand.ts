// A test stand: a temporary user (its ~/.harness), a project directory, a hub with agents that
// answer from a scripted model, and clients connected to it. Everything lives under one temporary
// directory removed by `down()` unless the test keeps it for its report, the apps registered in it
// with macOS's LaunchServices unregistered first (launch-services.ts).

import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";
import type { Clock } from "#protocol/clock.ts";
import { layoutOf, type Layout } from "#protocol/layout.ts";
import type { HapRecord } from "#protocol/hap.ts";
import { HubConnection } from "#client/connection.ts";
import { Hub, type HubConfig } from "#hub/hub.ts";
import { inProcessTransport, unixTransport } from "#hub/endpoints/transports.ts";
import { listenUnix, socketPath } from "#hub/endpoints/unix.ts";
import { gatePath, type ScriptedTurn } from "./scenario-model.ts";
import type { ClaudeTurn } from "../fakes/anthropic-api.ts";
import type { Server } from "node:net";
import { readLogs } from "#hub/log-files.ts";
import { watched, watchdog } from "../watchdog.ts";
import { bundledBin, bundledBrowser } from "../capture/rasterize.ts";
import { closeHeld } from "#extension/browser/holder.ts";
import { holderPlace, readPid } from "#extension/browser/holder-place.ts";
import { disownHome, killHolder, ownHome, processAlive, STAND_DATA_DIR, STAND_ROOT_PREFIX, sweepOrphans } from "./orphans.ts";
import { until } from "../wait.ts";
import { unregisterApps } from "./launch-services.ts";
import { TEST_IDENTIFIERS_ENV } from "./app-identifiers.ts";
import type { PermissionState } from "#protocol/hub.ts";
import { PERMISSIONS_ENV, platformPermissions } from "#hub/macos-permissions.ts";
import { writeAtomic } from "#store/atomic.ts";
import type { Manifest } from "#extension/manifest.ts";

const SCENARIO_MODEL_PATH = fileURLToPath(new URL("./scenario-model.ts", import.meta.url));
const PROBE_EXTENSION_PATH = fileURLToPath(new URL("./probe-extension.ts", import.meta.url));
const TEST_CLAUDE_PATH = fileURLToPath(new URL("../fakes/claude.ts", import.meta.url));
export const MCP_PROBE_PATH = fileURLToPath(new URL("../fakes/mcp-server.ts", import.meta.url));
/** The stand-in for telegram-mcp (fakes/telegram-mcp.ts): a test manifest's `bin.telegram-mcp` runs it. */
export const TELEGRAM_MCP_FAKE_PATH = fileURLToPath(new URL("../fakes/telegram-mcp.ts", import.meta.url));

/**
 * A stand's home without its hub: a temporary user (its ~/.harness with the scripted model), a
 * project, and the environment its agents need. The product's own hub runs on it (product.ts): a
 * real `harness` with `HARNESS_HOME = dataDir` and `env`.
 */
export type StandHome = {
  root: string;
  dataDir: string;
  /** Where everything is under `dataDir` (pi's agent directory, the hub's files). */
  layout: Layout;
  project: string;
  /** The user's own home (HOME of its hub and agents): its ~/.ssh is where cage looks for the user's key. */
  userHome: string;
  /** What agents of this home need in their environment (the scripted model, no user configuration). */
  env: Record<string, string>;
  /** Queues the model's next turns (each request plays the next queued turn, across agents). */
  script(turns: ScriptedTurn[]): void;
  /** Opens a gate: the turns held `until` it answer. */
  open(gate: string): void;
  /**
   * The macOS permissions its hub tells (HARNESS_PERMISSIONS), on every system alike: none (the
   * default), a hub not on macOS; seen at the hub's start and its next check.
   */
  permissions(states: PermissionState[] | undefined): void;
  /** Models of the scenario provider besides `scripted` (`<provider>/<id>`: of that provider, scenario-model.ts), for agents started from now on. */
  models(ids: string[]): void;
  /**
   * Queues the next turns of the Messages API the stand's real Claude Code talks to (each streamed
   * request plays the next one, across Claude processes: testkit/fakes/anthropic-api.ts); `auth`
   * logs it in (by default) or out from now on.
   */
  claude(turns: ClaudeTurn[], state?: { auth?: "ok" | "out" }): void;
  /** Each start of Claude Code for a run: its argv, the environment harness gave it, its process. */
  claudeStarts(): { argv: string[]; env: Record<string, string>; pid: number }[];
  /** The Messages API requests Claude Code made, in order: what the model was given. */
  claudeRequests(): ClaudeRequest[];
  /** The requests the model received, in order: { agent: "main" | <profile>, context }. */
  requests(): unknown[];
  /** Removes the home. */
  remove(): void;
};

export type Stand = StandHome & {
  hub: Hub;
  /** A client of the hub: in its process (its own machine's), or on its socket naming its machine (`machine`: another's window). */
  connect(via?: "inproc" | "unix", options?: { machine?: string }): Promise<HubConnection>;
  /** The hub stopped (its agents, its browser host), the stand's files kept until `down()`. */
  stop(): Promise<void>;
  down(): Promise<void>;
};

export type StandOptions = {
  name?: string;
  /** The hub's account, its machine `<user>@<host>`: alice@harness by default; another machine's stand names its own. */
  account?: { user: string; hostname: string };
  /** A built bundle (its directory): agents run its sources with its manifest — packages, MCP servers, tools. */
  bundle?: string;
  /** Without a bundle: the agents' manifest, a test's own (its MCP servers' commands). */
  manifest?: string;
  /** The hub's clock (summaries, idle unloading, backoff); the system's by default. */
  clock?: Clock;
  maxAgents?: number;
  /** At most these many entries and bytes a journal_read answers with (the hub's default when absent): small, to test loading a session page by page. */
  journalPage?: { entries: number; bytes: number };
  /** A hub declared a shared server (its agents get the `server` skill). */
  server?: boolean;
  /** Claude Code on Anthropic's API with the user's login (the live check, tests/live/): its path. */
  claudeCommand?: string;
  /** The agents' mcp.json configures the test MCP server `probe` (fakes/mcp-server.ts). */
  mcpProbe?: boolean;
  /** The user has a key without a passphrase (~/.ssh/id_ed25519): the store of secrets takes it as this machine's. */
  sshKey?: boolean;
  /** Models of the scenario provider besides `scripted` (`<provider>/<id>`: of that provider) for every agent, the first included (`models()` later). */
  models?: string[];
  /** The model sessions start with (`<provider>/<id>`); `scenario/scripted` by default. */
  model?: string;
  /** The scripted model writes this many tokens a second (a turn watched while it is written); at once by default. */
  tokensPerSecond?: number;
  /** The longest timeout a bash call may have (seconds): the product's 30 here; a day by default, so that a scripted command waiting for a step is never stopped by a slow machine's chance. */
  bashMaxS?: number;
  /** The system's proxy of the stand's environment (HTTPS_PROXY, ALL_PROXY, NO_PROXY…); none by default, whatever the machine's. */
  systemProxy?: Record<string, string>;
  /** Files of the project, by their path in it (its own skills, extensions, settings), written before any agent starts. */
  projectFiles?: Record<string, string>;
  /** Files of the hub's home, by their path in it (`hub/workspace.json`), written before the hub starts (it reads its documents once); one that names the home's paths, made from its directory. */
  hubFiles?: Record<string, string | ((dataDir: string) => string)>;
  /** The hub's name behind a router (its credentials start with it). */
  route?: string;
  /** The file the hub keeps while it may sleep. */
  idleMarker?: string;
  /**
   * What the hub is told is new for its bundle (its manifest, the installed `harness` on its PATH,
   * GitHub's answers), and its manifest's recipe of an update (`harness update` started by the
   * hub reads it from `env`'s HARNESS_MANIFEST); nothing is asked by default.
   */
  updates?: { env: NodeJS.ProcessEnv; manifest: string; fetch?: typeof fetch; revision?: string };
  /** How the hub keeps the machine awake while it works (a test's holder); by default a stand never holds it. */
  keepAwake?: HubConfig["keepAwake"];
  /** The providers' proxy the system's configuration declares. */
  providerProxy?: HubConfig["providerProxy"];
};

function madeOrRemoved<T>(home: StandHome, make: () => T): T {
  try {
    return make();
  } catch (error) {
    home.remove();
    throw error;
  }
}

export async function createStand(options: StandOptions = {}): Promise<Stand> {
  const home = createStandHome(options);
  for (const [path, content] of Object.entries(options.hubFiles ?? {})) {
    mkdirSync(dirname(join(home.dataDir, path)), { recursive: true });
    // a file that names the home's own paths is made once the home is
    writeFileSync(join(home.dataDir, path), typeof content === "string" ? content : content(home.dataDir));
  }
  // a hub that fails as it is made leaves no stand: its home goes, the watchdog no longer watches it
  const hub = madeOrRemoved(home, () => new Hub({
    name: options.name ?? "test",
    dataDir: home.dataDir,
    harnessVersion: "test",
    // the same on every machine: screens compare between them
    account: options.account ?? { user: "alice", hostname: "harness" },
    agentCommand: options.bundle !== undefined ? [process.execPath, join(options.bundle, "share/harness/src/dist/agent.js")] : undefined,
    agentEnv: {
      ...home.env,
      // agents of a stand run the checkout without the bundle's MCP servers and packages, or a bundle with all of them
      HARNESS_MANIFEST: options.bundle !== undefined ? join(options.bundle, "share/harness/manifest.json") : (options.manifest ?? ""),
      // the machine's browsers of a stand without a bundle: the development shell's bundle's browser (its holder, its fonts)
      ...(options.bundle === undefined && bundledBrowser() !== undefined ? { HARNESS_BROWSER: bundledBrowser() } : {}),
      ...(options.bundle === undefined && bundledBin("browserHolder") !== undefined ? { HARNESS_BROWSER_HOLDER: bundledBin("browserHolder") } : {}),
      ...(options.bundle === undefined && bundledBin("browserExtension") !== undefined ? { HARNESS_BROWSER_EXTENSION: bundledBin("browserExtension") } : {}),
      ...(options.bundle === undefined && bundledBin("browserFonts") !== undefined ? { HARNESS_BROWSER_FONTS: bundledBin("browserFonts") } : {}),
    },
    clock: options.clock,
    maxAgents: options.maxAgents,
    journalPage: options.journalPage,
    ...(options.route !== undefined ? { route: options.route } : {}),
    ...(options.idleMarker !== undefined ? { idleMarker: options.idleMarker } : {}),
    ...(options.providerProxy !== undefined ? { providerProxy: options.providerProxy } : {}),
    // the user's store of secrets in the stand's home, its key the stand user's (sshKey)
    secrets: { root: home.dataDir },
    // a stand's hub asks nothing of GitHub nor of the machine's own installed harness, unless a test gives both
    updates: options.updates ?? { env: { HARNESS_UPDATE_CHECK: "off" } },
    // a stand keeps no machine awake, the same on every machine: its holder holds nothing (or is the test's)
    keepAwake: options.keepAwake ?? { hold: () => ({ pid: undefined, stop: () => undefined, onExit: () => undefined }), available: async () => ({ ok: true }) },
    // the macOS permissions of the stand's file, as the product's hub on it reads them
    permissions: platformPermissions(home.env),
  }));
  const connections: HubConnection[] = [];
  let server: Server | undefined;
  // one stop, however many ask for it (the watchdog's, the teardown's): each waits for the hub's whole end,
  // so a teardown never removes the home under a hub still closing (its agents then outlive the test's process)
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      for (const connection of connections) {
        connection.close();
      }
      server?.close();
      await hub.close();
    })();
    return stopping;
  };
  // a hang: the hub stops, so what the test awaits of it outside the testkit's waits (a request, a client's call through it) fails
  const letGo = watchdog.watch({ name: "the stand's hub", progress: () => 0, onHang: () => void stop() });
  return {
    ...home,
    hub,
    async connect(via = "inproc", options = {}) {
      let connection: HubConnection;
      if (via === "unix") {
        const path = socketPath(home.dataDir);
        server ??= await listenUnix(hub, path);
        connection = await HubConnection.open(await unixTransport(path), { client: "test", machine: options.machine ?? hub.machine });
      } else {
        connection = await HubConnection.open(inProcessTransport(hub), { client: "test" });
      }
      connections.push(connection);
      return connection;
    },
    stop,
    async down() {
      letGo();
      await stop();
      // the machine's browser outlives its hub: closed as Chrome closes, its holder's end awaited
      const holder = readPid(holderPlace(home.dataDir).holderPid);
      if (holder !== undefined && (await closeHeld(home.dataDir))) {
        await until(() => !processAlive(holder), "the browser's holder ends");
      } else {
        // no machine's browser was opened, or it was closed
      }
      home.remove();
    },
  };
}

/** How long a stand's root is (`<tmpdir>/hs-…-XXXXXX`) on every machine. */
export const STAND_ROOT_WIDTH = 24;

// A process with stands has a temporary directory short enough for STAND_ROOT_WIDTH: /tmp, a
// build's /build as they are; macOS's /var/folders/…/T is too long, so /tmp's real path (real, as
// the product and the terminal's `pwd` show it). The whole process, not only the stands' roots: a
// hub in it takes the user's files from the temporary directory (a file an agent sends), and the
// stands' are there.
if (tmpdir().length > STAND_ROOT_WIDTH - 10) {
  process.env.TMPDIR = realpathSync("/tmp");
} else {
  // short enough
}

/**
 * The agents' manifest, written into `dir`: the development shell's (its cage, its tools, as the
 * bundle gives them to agents), every bundled MCP server the quiet probe (none is the test's), no
 * desktop; `bin` and `versions` over it (a test's stand-in of one server).
 */
export function quietManifest(dir: string, over: { bin?: Record<string, string>; versions?: Record<string, string> } = {}): string {
  const devShell = process.env.HARNESS_MANIFEST;
  if (devShell === undefined || devShell === "") {
    throw new Error("no development shell's manifest (HARNESS_MANIFEST): nix/check.sh gives it");
  } else {
    const manifest = JSON.parse(readFileSync(devShell, "utf8")) as Manifest;
    const quiet = join(dir, "quiet-mcp");
    writeFileSync(quiet, `#!/bin/sh\nexec '${process.execPath}' '${MCP_PROBE_PATH}' "$@"\n`);
    chmodSync(quiet, 0o755);
    const { "agent-desktop": _desktop, ...bundled } = manifest.bundled ?? {};
    const path = join(dir, "manifest.json");
    writeFileSync(
      path,
      JSON.stringify({
        ...manifest,
        versions: { ...manifest.versions, ...over.versions },
        bin: { ...manifest.bin, lightpanda: quiet, "playwright-mcp": quiet, "chrome-devtools-mcp": quiet, node: quiet, ...over.bin },
        bundled,
      }),
    );
    return path;
  }
}

/** A key of the user's without a passphrase, as ssh-keygen would leave it (`~/.ssh/id_ed25519`): what cage finds itself. */
export function writeSshKey(userHome: string, name = "id_ed25519"): void {
  mkdirSync(join(userHome, ".ssh"), { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(join(userHome, ".ssh", name), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
}

export function createStandHome(options: Pick<StandOptions, "server" | "claudeCommand" | "mcpProbe" | "sshKey" | "tokensPerSecond" | "bashMaxS" | "systemProxy" | "projectFiles" | "models" | "model"> = {}): StandHome {
  // short: unix socket paths are limited to about 100 bytes; and of one width wherever the temporary
  // directory is: screens show the project's path, and compare between machines
  // the homes of processes that ended without removing them go first: their browsers outlive them
  sweepOrphans();
  const root = mkdtempSync(join(tmpdir(), `${STAND_ROOT_PREFIX}${"-".repeat(STAND_ROOT_WIDTH - tmpdir().length - 10)}`));
  ownHome(root);
  const dataDir = join(root, STAND_DATA_DIR);
  const project = join(root, "project");
  // the agents' temp directory is scratch space in every mode: a sibling of the project, so the project is not inside it
  const agentTmp = join(root, "tmp");
  const agentDir = layoutOf(dataDir).agent;
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(project, { recursive: true });
  for (const [path, text] of Object.entries(options.projectFiles ?? {})) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  mkdirSync(agentTmp, { recursive: true });
  const agentHome = join(root, "home");
  mkdirSync(agentHome, { recursive: true });
  if (options.sshKey === true) {
    writeSshKey(agentHome);
  } else {
    // the user has no key: the store of secrets waits for one
  }
  {
    const model = options.model ?? "scenario/scripted";
    const slash = model.indexOf("/");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: model.slice(0, slash), defaultModel: model.slice(slash + 1) }));
  }
  if (options.mcpProbe === true) {
    writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { probe: { description: "The test MCP server", command: process.execPath, args: [MCP_PROBE_PATH] } } }));
  } else {
    // no MCP servers of the user
  }
  const scenarioPath = join(root, "scenario.json");
  const requestsPath = join(root, "requests.jsonl");
  const modelsPath = join(root, "models.json");
  const permissionsPath = join(root, "permissions.jsonl");
  /** The scripted model's models, and a configured key for each of their providers: pi checks the provider's auth before every prompt. */
  const writeModels = (ids: string[]): void => {
    writeFileSync(modelsPath, JSON.stringify(ids));
    const authPath = join(agentDir, "auth.json");
    const auth = existsSync(authPath) ? (JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>) : {};
    const providers = ["scenario", ...ids.flatMap((id) => (id.indexOf("/") > 0 ? [id.slice(0, id.indexOf("/"))] : []))];
    const missing = providers.filter((provider) => auth[provider] === undefined);
    if (missing.length > 0) {
      writeFileSync(authPath, JSON.stringify({ ...auth, ...Object.fromEntries(missing.map((provider) => [provider, { type: "api_key", key: "scripted" }])) }), { mode: 0o600 });
    } else {
      // every provider has its key already (a login a test made stays)
    }
  };
  writeModels(options.models ?? []);
  writeFileSync(scenarioPath, "[]");
  // the real Claude Code against the emulated Messages API, its turns scripted with stand.claude()
  const claudeDir = join(root, "cc");
  const claudeCommand = join(root, "claude");
  mkdirSync(join(claudeDir, "config"), { recursive: true });
  writeFileSync(join(claudeDir, "turns.json"), "[]");
  let claudeInstalls = 0;
  const realClaude = process.env.HARNESS_TEST_CLAUDE !== undefined ? `HARNESS_TEST_CLAUDE=${JSON.stringify(process.env.HARNESS_TEST_CLAUDE)} ` : "";
  // its arguments go to the wrapper in a file: a `node` command line with harness's prompt in it would
  // look like a Pi harness to process scanners (magic-context's migration guard)
  writeFileSync(
    claudeCommand,
    `#!/bin/sh\nargs=$(mktemp ${JSON.stringify(join(claudeDir, "args.XXXXXX"))}) || exit 1\nif [ "$#" -gt 0 ]; then printf '%s\\000' "$@" > "$args"; fi\n${realClaude}exec ${JSON.stringify(process.execPath)} ${JSON.stringify(TEST_CLAUDE_PATH)} "$args"\n`,
    { mode: 0o755 },
  );
  // the records written whole: what follows the last line end is still being written by its process
  const lines = <T>(path: string): T[] =>
    existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .slice(0, -1)
          .map((line) => JSON.parse(line) as T)
      : [];

  // the stand's part in the watchdog: its logs (every process of it writes them) and its fakes' requests
  const logged = logProgress(layoutOf(dataDir).log);
  const letGo = watchdog.watch({
    name: `stand ${root}`,
    progress: () => [logged(), bytesUnder(requestsPath), bytesUnder(join(claudeDir, "requests.jsonl")), existsSync(`${scenarioPath}.gates`) ? readdirSync(`${scenarioPath}.gates`).length : 0].join(","),
    describe: () => {
      const records = readLogs(layoutOf(dataDir).log);
      const sources = [...new Set(records.map((record) => record.source))];
      return sources
        .map((source) => [`${source}:`, ...records.filter((record) => record.source === source).slice(-12).map((record) => `  ${JSON.stringify(record).slice(0, 400)}`)].join("\n"))
        .join("\n");
    },
  });

  const env: Record<string, string> = {
      ...(options.server === true ? { HARNESS_SERVER: "1" } : {}),
      // the user's own configuration (extensions' settings in ~/.config, ~/.claude) stays out of a stand;
      // a real Claude Code needs its login in the real home
      ...(options.claudeCommand === undefined
        ? {
            HOME: agentHome,
            XDG_CONFIG_HOME: join(agentHome, ".config"),
            XDG_DATA_HOME: join(agentHome, ".local/share"),
            XDG_STATE_HOME: join(agentHome, ".local/state"),
            XDG_CACHE_HOME: join(agentHome, ".cache"),
          }
        : {}),
      TMPDIR: agentTmp,
      // the machine's user's key stays out of a stand: cage looks in the stand user's ~/.ssh alone (sshKey)
      CAGE_SSH_IDENTITY: "",
      // no model catalog refresh from the network: the scripted model is the only one
      PI_OFFLINE: "1",
      HARNESS_EXTRA_EXTENSIONS: `${SCENARIO_MODEL_PATH}:${PROBE_EXTENSION_PATH}`,
      HARNESS_TEST_SCENARIO: scenarioPath,
      HARNESS_TEST_REQUESTS: requestsPath,
      HARNESS_TEST_MODELS: modelsPath,
      ...(options.tokensPerSecond !== undefined ? { HARNESS_TEST_TOKENS_PER_SECOND: String(options.tokensPerSecond) } : {}),
      HARNESS_BASH_MAX_S: String(options.bashMaxS ?? 24 * 3600),
      // the machine's proxy stays out of a stand (an empty variable is none, as for curl); a test gives its own
      ...Object.fromEntries(["https_proxy", "http_proxy", "all_proxy", "no_proxy"].flatMap((name) => [[name, ""], [name.toUpperCase(), ""]])),
      ...options.systemProxy,
      HARNESS_CLAUDE: options.claudeCommand ?? claudeCommand,
      HARNESS_TEST_CLAUDE_DIR: claudeDir,
      HARNESS_TEST_GATES: `${scenarioPath}.gates`,
      // the machine's browsers of a stand show no windows; its holder is no service of the user's
      HARNESS_BROWSER_HEADLESS: "1",
      HARNESS_BROWSER_SCOPE: "session",
      // a stand's hub places no system browser: its home (a real one, for a real Claude Code) is not the stand's
      HARNESS_BROWSER_APP: "off",
      // whatever places a stand's apps gives them test identifiers: the real ones are the operator's grants
      ...TEST_IDENTIFIERS_ENV,
      // a stand's hub keeps no machine awake, and shows it can on every machine
      HARNESS_KEEP_AWAKE: "none",
      // a stand's hub tells the macOS permissions of its file, on every machine: none while it has none
      [PERMISSIONS_ENV]: permissionsPath,
      // must never reach Claude: harness runs it on the user's subscription only
      ANTHROPIC_API_KEY: "sk-must-not-pass",
  };

  return {
    root,
    dataDir,
    layout: layoutOf(dataDir),
    project,
    userHome: agentHome,
    env,
    permissions(states) {
      if (states === undefined) {
        rmSync(permissionsPath, { force: true });
      } else {
        writeFileSync(permissionsPath, states.map((state) => `${JSON.stringify(state)}\n`).join(""));
      }
    },
    models(ids) {
      writeModels(ids);
    },
    claude(turns, state) {
      // Claude plays turns in order across calls: each call adds the next ones
      // replaced whole, never rewritten in place: the fake API reads it at every request, maybe meanwhile
      const turnsPath = join(claudeDir, "turns.json");
      writeAtomic(turnsPath, JSON.stringify([...(JSON.parse(readFileSync(turnsPath, "utf8")) as ClaudeTurn[]), ...turns]));
      const statePath = join(claudeDir, "state.json");
      const before = existsSync(statePath) ? readFileSync(statePath, "utf8") : JSON.stringify({});
      if (state !== undefined && JSON.stringify(state) !== before) {
        // logged in or out: as after a login, its executable is checked again
        writeFileSync(statePath, JSON.stringify(state));
        claudeInstalls += 1;
        const at = new Date(Date.now() + claudeInstalls * 1000);
        utimesSync(claudeCommand, at, at);
      } else {
        // as it was
      }
    },
    claudeStarts() {
      return lines(join(claudeDir, "starts.jsonl"));
    },
    claudeRequests() {
      return lines(join(claudeDir, "requests.jsonl"));
    },
    script(turns) {
      // the model plays turns in order across scripts: each script adds the next ones
      // replaced whole, never rewritten in place: an agent reads it at every request, maybe meanwhile
      // (a request that read it truncated failed with "Unexpected end of JSON input" and lost its turn)
      const queued = JSON.parse(readFileSync(scenarioPath, "utf8")) as unknown[];
      writeAtomic(scenarioPath, JSON.stringify([...queued, ...turns]));
    },
    open(gate) {
      const path = gatePath(scenarioPath, gate);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
    },
    requests() {
      return lines(requestsPath);
    },
    remove() {
      letGo();
      // a browser's holder left running (a stand removed without its down): its end ends its Chrome
      killHolder(dataDir, "SIGKILL");
      // the apps placed in it leave the user's LaunchServices with it
      unregisterApps(root);
      disownHome(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A content block of a Messages API request, as far as tests read it. */
export type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: string; media_type?: string; data?: string } }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content?: string | ClaudeBlock[]; is_error?: boolean }
  | { type: string };

/** A Messages API request Claude Code made. */
export type ClaudeRequest = {
  model: string;
  system?: string | { type: "text"; text: string }[];
  /** Claude Code's own environment comes as a message of the role `system`. */
  messages: { role: "user" | "assistant" | "system"; content: string | ClaudeBlock[] }[];
  tools?: { name: string; description?: string; input_schema?: unknown }[];
  thinking?: { type: string; display?: string; budget_tokens?: number };
};

/** Waits for the first HAP record of an agent that matches (a registered wait: the watchdog fails a hang). */
export function nextRecord(connection: HubConnection, agent: string, match: (record: HapRecord & { type: string; [key: string]: unknown }) => boolean): Promise<HapRecord & { [key: string]: unknown }> {
  let off = (): void => undefined;
  const record = new Promise<HapRecord & { [key: string]: unknown }>((resolve) => {
    off = connection.onHap((from, received) => {
      if (from === agent && match(received as never)) {
        off();
        resolve(received as never);
      } else {
        // not this one
      }
    });
  });
  return watched(record, `a matching record from ${agent}`).finally(() => off());
}

/** A record's fields that change with every repetition of the same thing: when, how long, which request. */
const VOLATILE = new Set(["at", "ms", "req", "forwarded", "connection", "seq", "records"]);

/** A record as what it tells, without its volatile fields. */
function meaning(line: string): string {
  try {
    return JSON.stringify(JSON.parse(line), (key, value: unknown) => (VOLATILE.has(key) ? undefined : value));
  } catch {
    return line; // not JSON (an agent's stderr): as it is
  }
}

/**
 * The progress of a stand's logs: the records its processes wrote under `dir` that tell something
 * new. What a process repeats on a clock (a client reading its sessions ahead, sending its log, a
 * loaded machine's stalls) tells nothing new after its first time, so it is no progress: a stand
 * waiting for what never comes falls silent however its clients poll. Each file is read on from
 * where the last look ended.
 */
function logProgress(dir: string): () => number {
  const read = new Map<string, { offset: number; partial: string }>();
  const told = new Set<string>();
  let count = 0;
  const look = (path: string): void => {
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return; // not there (yet), or gone
    }
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) {
        look(join(path, name));
      }
    } else {
      const seen = read.get(path) ?? { offset: 0, partial: "" };
      if (stat.size > seen.offset) {
        const fd = openSync(path, "r");
        const chunk = Buffer.alloc(stat.size - seen.offset);
        readSync(fd, chunk, 0, chunk.length, seen.offset);
        closeSync(fd);
        const lines = (seen.partial + chunk.toString("utf8")).split("\n");
        const partial = lines.pop() ?? "";
        for (const line of lines) {
          const said = meaning(line);
          if (!told.has(said)) {
            told.add(said);
            count += 1;
          } else {
            // told before: a repetition
          }
        }
        read.set(path, { offset: stat.size, partial });
      } else {
        // nothing new
      }
    }
  };
  return () => {
    look(dir);
    return count;
  };
}

/** The bytes of a file, or of every file under a directory (0: none). */
function bytesUnder(path: string): number {
  try {
    const stat = statSync(path);
    return stat.isDirectory() ? readdirSync(path).reduce((total, name) => total + bytesUnder(join(path, name)), 0) : stat.size;
  } catch {
    return 0; // not there (yet), or gone
  }
}
