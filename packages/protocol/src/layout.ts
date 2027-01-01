// Where everything of a user's harness lives under its home (~/.harness, or $HARNESS_HOME): one map,
// read by the hub, its agents and the clients.
//
//   agent/    the agent library's directory (AGENT_DIR_ENV): settings.json, auth.json, models.json,
//             mcp*.json, themes/, extensions/, skills/, subagents/
//   hub/      the hub's: settings.json, defaults.json, workspace.json, devices.json, pairings.json,
//             schedules.json (the sessions' timers), config.json, sessions/, index.db (the sessions' journals' index), attachments/,
//             clients/ (the web clients' stores)
//   client/   this machine's clients': remotes.json, window.json, settings.json, sessions.db (the hubs' journals),
//             files/ (copies of the files shown in sessions of other machines' hubs), cache/images/
//             (the transcript's images as PNG by the SHA-256 of their source: a cache, removable whole)
//   browser/  the machine's browser (the hub's browser host): profile/ (Chrome's user data directory)
//   magic-context/  harness's own magic-context, apart from any other on the machine: its data
//             (context.db, …) and its user configuration, magic-context.jsonc
//   run/      what lives while processes do: hub.sock, hub.lock, locks/, browser/ (the machine's
//             browser's launch: its holder's socket and state, extension/browser/holder.ts)
//   log/      the logs: commands/ the output of the sessions' commands, a database a session
//   macos/    (macOS) harness's signing of its Harness.app: signing.keychain-db (a keychain of its
//             own), signing.password; kitty-config, a link to the bundle's kitty configuration
//             (packages/hub/src/macos-signing.ts, apps.ts)
//
// Paths are joined with "/" (the hub and its clients that read them run on Unix-like systems).

/**
 * Where the agent library (pi, named harness by its `piConfig`) finds its directory: the variable it
 * derives from its name.
 */
export const AGENT_DIR_ENV = "HARNESS_CODING_AGENT_DIR";

export type Layout = {
  home: string;
  /** The agent library's directory (AGENT_DIR_ENV). */
  agent: string;
  hub: string;
  /** The hub's own settings (its log, retention, network access). */
  hubSettings: string;
  /** The defaults new sessions take (madness, model), written by agents under a lock. */
  defaults: string;
  /** The references behind magic-context's models (its file holds their exact models), written by agents under a lock. */
  modelRefs: string;
  workspace: string;
  /** The sessions' timers that have not ended: when the hub starts each one's agent (hub/src/schedules.ts). */
  schedules: string;
  /** A service's configuration when `--config` names none. */
  hubConfig: string;
  sessions: string;
  /** The hub's index of the sessions' journals: derived, built again from them (journal-index.ts). */
  hubIndex: string;
  attachments: string;
  /** The stores of the web clients this hub serves, one per client (`<id>/settings.json`, `window.json`, `remotes.json`). */
  clients: string;
  client: string;
  remotes: string;
  window: string;
  /** This machine's TUI's interface settings. */
  clientSettings: string;
  /** The client store's layout: the number of its last step applied (protocol/layouts/client.ts). */
  clientLayout: string;
  /** This machine's TUIs' store: the copies of their hubs' journals (client/store, a cache). */
  sessionsDb: string;
  /** This machine's TUIs' copies of the files shown in their hubs' sessions (`<hub>/<session>/<name>`), removed with their session's copy. */
  clientFiles: string;
  /** The transcript's images as PNG by the SHA-256 of their source (tui/src/image-cache.ts): a cache, removable whole, made again. */
  clientImages: string;
  run: string;
  socket: string;
  /** Who holds the hub on this machine (a window's or a service's pid). */
  hubLock: string;
  /** One agent per session: `<session id>.lock`. */
  locks: string;
  log: string;
  /** Each agent's raw stderr: `<agent id>.stderr` (the hub removes it once the agent ended: hub/log-retention.ts). */
  agentStderr: string;
  /** The output of the sessions' commands, one database a session: `<session id>.db` (store/command-output.ts). */
  commandOutput: string;
  /** The browser host's raw output, a file a day: `<YYYY-MM-DD>.stderr`. */
  browserHostLog: string;
  /** What launchd writes of the macOS service's job (its plist's StandardOutPath, StandardErrorPath): the hub moves it into `hubServiceDays`. */
  hubServiceLog: string;
  /** The service's job's output, a file a day: `<YYYY-MM-DD>.log`. */
  hubServiceDays: string;
  /** The machine's browser: its profile (Chrome's user data directory). */
  browserProfile: string;
  /** The machine's browser's launch: its holder's socket and state (extension/browser/holder.ts). */
  browserRun: string;
  /** An update of harness in its configuration (`harness update`): its state, its phases' logs, the lock it kept. */
  update: string;
  updateRun: string;
  /** macOS: harness's signing of its Harness.app and the app's kitty configuration (0700). */
  macos: string;
  /** The keychain of harness's own code signing certificate (Apple's format: no document). */
  signingKeychain: string;
  /** That keychain's password (0600). */
  signingPassword: string;
  /** A link to the kitty configuration of the bundle that placed Harness.app (its Info.plist names this path). */
  kittyConfig: string;
  /** One placing of the apps at a time (`harness __apps`, the hub's start). */
  appsLock: string;
  /**
   * harness's own magic-context: its data (MAGIC_CONTEXT_STORAGE_DIR) and its user configuration,
   * `magic-context.jsonc` (MAGIC_CONTEXT_CONFIG_DIR), both set by the agent.
   */
  magicContext: string;
};

/**
 * pi's directory of an absolute working directory's sessions under the sessions directory (its
 * session manager's getDefaultSessionDirPath): `--<cwd, "/" and ":" as "-">--`.
 */
export function cwdSessionsDir(sessions: string, cwd: string): string {
  return `${sessions}/--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

export function layoutOf(home: string): Layout {
  const at = (...parts: string[]): string => [home.replace(/\/+$/, ""), ...parts].join("/");
  return {
    home,
    agent: at("agent"),
    hub: at("hub"),
    hubSettings: at("hub", "settings.json"),
    defaults: at("hub", "defaults.json"),
    modelRefs: at("hub", "model-refs.json"),
    workspace: at("hub", "workspace.json"),
    schedules: at("hub", "schedules.json"),
    hubConfig: at("hub", "config.json"),
    sessions: at("hub", "sessions"),
    hubIndex: at("hub", "index.db"),
    attachments: at("hub", "attachments"),
    clients: at("hub", "clients"),
    client: at("client"),
    remotes: at("client", "remotes.json"),
    window: at("client", "window.json"),
    clientSettings: at("client", "settings.json"),
    clientLayout: at("client", "layout.json"),
    sessionsDb: at("client", "sessions.db"),
    clientFiles: at("client", "files"),
    clientImages: at("client", "cache", "images"),
    run: at("run"),
    socket: at("run", "hub.sock"),
    browserProfile: at("browser", "profile"),
    browserRun: at("run", "browser"),
    hubLock: at("run", "hub.lock"),
    locks: at("run", "locks"),
    log: at("log"),
    agentStderr: at("log", "agents"),
    browserHostLog: at("log", "browser-host"),
    commandOutput: at("log", "commands"),
    hubServiceLog: at("log", "hub-service.log"),
    hubServiceDays: at("log", "hub-service"),
    update: at("update"),
    updateRun: at("update", "state.json"),
    macos: at("macos"),
    signingKeychain: at("macos", "signing.keychain-db"),
    signingPassword: at("macos", "signing.password"),
    kittyConfig: at("macos", "kitty-config"),
    appsLock: at("run", "apps.lock"),
    magicContext: at("magic-context"),
  };
}
