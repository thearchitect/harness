// A TUI window, put together the one way: the client model with its hubs named by this client
// (this machine's `local`, remotes by remotes.json), its log, the workbench, the window as it was
// left, what this start opens, the app. `harness` runs it on the process's terminal and this
// machine's hub; the tests run the very same with a virtual terminal and a stand's hub — only the
// effects outside the window (terminal, clipboard, browser, where views are kept) are given.

import type { Terminal } from "@earendil-works/pi-tui";
import { hostname } from "node:os";
import type { HubConnection } from "#client/connection.ts";
import { ClientLog } from "#client/model/client-log.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { ClientSettings, memoryClientStore, type ClientStore } from "#client/settings/client-settings.ts";
import { SqlStore, type OpenedStore } from "#client/store/store.ts";
import { nodeSqlDriver } from "#tui/sql-node.ts";
import type { ViewStateStore } from "#client/workbench/view-state.ts";
import { Workbench, type UpdateHook } from "#client/workbench/workbench.ts";
import { join } from "node:path";
import { LogFiles, sweepLogDays } from "#hub/log-files.ts";
import { machineIdentity } from "#hub/machine.ts";
import { layoutOf } from "#protocol/layout.ts";
import { fileCopies } from "#tui/file-copies.ts";
import { downloadsDir, saveInto, systemFileEffects, type FileEffects } from "#tui/file-desk.ts";
import { isLogLevel } from "#protocol/log.ts";
import { App, clientThemes } from "#tui/app.ts";
import { openImageWorker } from "#tui/image-client.ts";
import { tuiUiRows } from "#tui/ui-settings.ts";
import type { Clipboard } from "#tui/clipboard.ts";
import { copyToClipboard } from "#tui/pi-internals.ts";
import { loadRenderers } from "#tui/presentation.ts";
import { redeemPairing } from "./admin.ts";
import { addRemote, type Remote } from "./remotes.ts";
import type { DocumentProblem } from "#protocol/documents/document.ts";

/** This machine's hub, as every window names it. */
export const LOCAL_HUB = "local";

/** What a start opens (harness's arguments). */
export type WindowStart =
  /** The window as it was left: its tabs, or choosing a new session's folder without any. */
  | { kind: "as-left" }
  /** `harness <dir>`: a new session in the directory. */
  | { kind: "new" }
  /** `harness -c`: the latest session of the directory (a new one without). */
  | { kind: "continue" }
  /** `harness --session <id>`: that session. */
  | { kind: "session"; id: string };

export type WindowOptions = {
  /** The harness home (its layout: log/tui, client/, the themes). */
  home: string;
  /** Where new sessions start. */
  cwd: string;
  version: string;
  /** A connection to this machine's hub (each reconnect calls it again). */
  connectLocal: () => Promise<HubConnection>;
  remotes: Remote[];
  connectRemote: (remote: Remote) => Promise<HubConnection>;
  start: WindowStart;
  /** `--model`: the started session's model. */
  model?: string;
  /** Where the window keeps its interface settings (the TUI's files; none: in memory). */
  store?: ClientStore;
  /** The client's copies of its hubs' journals and what opening them did (the TUI's sessions.db on its thread, openTuiStore; none: in memory, on the window's thread). */
  sessions?: OpenedStore;
  /** pi extensions whose renderers the transcript uses. */
  extensions: string[];
  /** Whether this window holds the hub (it stops with it). */
  holdsHome: () => boolean;
  update?: UpdateHook;
  /** Where the window keeps its view (the TUI's file; none: not kept). */
  viewStore?: ViewStateStore;
  /** Whether the window keeps its log on disk while no hub takes it (the TUI: log/tui). */
  ownLog: boolean;
  onQuit(): void;
  /** What a start could not do (`--session` not found): the process's stderr. */
  onProblem(message: string): void;
  /** The effects outside the window; the process's terminal, the system clipboard, the browser by default. */
  terminal?: Terminal;
  clipboard?: Clipboard;
  openUrl?: (url: string) => void;
  copyText?: (text: string) => Promise<void>;
  /** What a file's actions do on this machine (open, its folder, the file on the clipboard), and where `save` puts it (`~/Downloads`). */
  files?: FileEffects;
  downloads?: string;
  /** Where a sign-in's way back listens on this machine (the TUI's callbackPort). */
  callbackPort?: (port: number) => number;
};

export type HarnessWindow = {
  client: ClientModel;
  workbench: Workbench;
  app: App;
  log: ClientLog;
};

export async function startWindow(options: WindowOptions): Promise<HarnessWindow> {
  // what goes wrong with this window's files is told in it (the client's notifications, once it is up)
  const early: DocumentProblem[] = [];
  let tell: ((problem: DocumentProblem) => void) | undefined;
  const store = options.store ?? memoryClientStore();
  store.problem = (problem) => {
    if (tell !== undefined) {
      tell(problem);
    } else {
      early.push(problem); // told when the workbench is up
    }
  };
  const ui = new ClientSettings(store);
  await ui.load();
  const sessions: OpenedStore = options.sessions ?? { store: new SqlStore(nodeSqlDriver(":memory:")), onNote: () => undefined };
  const client = new ClientModel(sessions.store, ui);
  const copyText = options.copyText ?? copyToClipboard;

  // the log first: everything after it is logged, to the hub (this machine's keeps log/tui); the
  // window removes the old days of its own copy alone, the hub's files are the hub's to remove
  let log: ClientLog;
  {
    const files = new LogFiles(layoutOf(options.home).log, "tui");
    log = new ClientLog({
      source: "tui",
      base: { client: `tui-${machineIdentity()}-${process.pid}`, pid: process.pid },
      ...(options.ownLog ? { local: { store: { append: (records) => files.append(records), sweep: (days) => void sweepLogDays([join(files.root, "tui")], "jsonl", days) }, mirror: false } } : {}),
      upload: () => (client.connections.has(LOCAL_HUB) ? (records) => client.connection(LOCAL_HUB).request("logs_put", { records }) : undefined),
      level: () => {
        const level = client.ui.get("log.level");
        return isLogLevel(level) ? level : "info";
      },
    });
    client.log = log.logger;
    client.log.info("start", { harness: options.version, argv: process.argv.slice(2), cwd: options.cwd, columns: process.stdout.columns, rows: process.stdout.rows, term: process.env.TERM, program: process.env.TERM_PROGRAM });
    // what opening the store did, and a failure of its thread later
    sessions.onNote((note) => client.storeNote(note));
  }

  // this machine's hub: the window's tabs are its workspace, so the first frame waits for it alone.
  // The remote hubs connect in the background (their state in the strip): nothing waits for them.
  // Each reconnects by itself after a loss or a failure.
  await client.addEndpoint(options.connectLocal, { home: true, name: LOCAL_HUB }).first;
  for (const remote of options.remotes) {
    client.addEndpoint(() => options.connectRemote(remote), { home: false, name: remote.name }).first.catch(() => undefined); // its state and the log tell it
  }

  const workbench = new Workbench(client, {
    cwd: options.cwd,
    holdsHome: options.holdsHome,
    copyText: (text) => void copyText(text),
    // the files shown in its sessions: copies of other machines' hubs' kept in client/files
    files: {
      kind: "paths",
      root: layoutOf(options.home).clientFiles,
      copies: fileCopies,
      ...(options.files ?? systemFileEffects),
      save: (path, name) => saveInto(options.downloads ?? downloadsDir(), path, name),
    },
    // + add in the strip: a hub's address and its one-time code; the token goes to remotes.json
    addHub: async (url, code) => {
      const name = new URL(url).hostname;
      const { token } = await redeemPairing(url, code, hostname());
      const remote: Remote = { name, url, token };
      addRemote(options.home, (problem) => tell?.(problem), remote);
      // the operator waits for the outcome of the code they gave
      await client.addEndpoint(() => options.connectRemote(remote), { home: false, name }).first;
    },
    themes: () => clientThemes(options.home),
    // the UI tab's rows of a terminal: its images, its transcript's drawing
    uiRows: () => tuiUiRows(client.ui),
    // the TUI listens on this machine for sign-ins of other machines' hubs
    relays: true,
    ...(options.viewStore !== undefined ? { viewStore: options.viewStore } : {}),
    ...(options.update !== undefined ? { update: options.update } : {}),
  });
  tell = (problem) => client.reportProblem(undefined, problem);
  for (const problem of early.splice(0)) {
    tell(problem);
  }
  const renderers = await loadRenderers(options.cwd, options.extensions);
  // an extension that did not load for its renderers: its rows drawn as pi's own, and told
  for (const problem of renderers.problems) {
    options.onProblem(`renderers not loaded: ${problem}`);
  }
  // the window as it was left: each tab's scroll and expanded output, the active tab, the hub
  await workbench.restoreViews();
  await openStart(client, workbench, options);

  const app = new App({
    client,
    workbench,
    renderers,
    cwd: options.cwd,
    onQuit: options.onQuit,
    ...(options.terminal !== undefined ? { terminal: options.terminal } : {}),
    ...(options.clipboard !== undefined ? { clipboard: options.clipboard } : {}),
    ...(options.openUrl !== undefined ? { openUrl: options.openUrl } : {}),
    ...(options.callbackPort !== undefined ? { callbackPort: options.callbackPort } : {}),
    // the transcript's images transcoded on their thread, kept in client/cache/images
    images: openImageWorker(layoutOf(options.home).clientImages),
    copyText,
  });
  await app.start();
  return { client, workbench, app, log };
}

/** What this start opens, then `--model` on the session it started. */
async function openStart(client: ClientModel, workbench: Workbench, options: WindowOptions): Promise<void> {
  const start = options.start;
  switch (start.kind) {
    case "session":
    case "continue": {
      const sessions = await client.sessions(LOCAL_HUB);
      const wanted =
        start.kind === "session"
          ? sessions.find((session) => session.id.startsWith(start.id))
          : sessions.filter((session) => session.cwd === options.cwd).sort((a, b) => b.modified - a.modified)[0];
      if (wanted !== undefined) {
        await workbench.openSession(LOCAL_HUB, wanted, "background");
      } else {
        options.onProblem(start.kind === "session" ? `no session ${start.id}` : "no session in this directory yet: starting a new one");
        await workbench.newTab(LOCAL_HUB, options.cwd, "background");
      }
      break;
    }
    case "new":
      await workbench.newTab(LOCAL_HUB, options.cwd, "background");
      break;
    case "as-left":
      // the window as it was left: what it shows, the App's start shows (Workbench.showStart)
      break;
    default:
      throw new Error(`unknown start: ${JSON.stringify(start satisfies never)}`);
  }

  // --model: on the started session once its agent runs (the first frame waits for neither)
  const model = options.model;
  const opened = workbench.activeTab();
  if (model !== undefined && opened !== undefined && start.kind !== "as-left") {
    const told = (error: unknown): void => options.onProblem(`--model ${model}: ${error instanceof Error ? error.message : String(error)}`);
    void workbench
      .ensureAgent(opened, "operator") // the operator's own word: --model
      .then(async () => {
        const agent = workbench.tabs().find((tab) => tab.hub === opened.hub && tab.sessionId === opened.sessionId)?.agent;
        if (agent !== undefined) {
          await client.connection(opened.hub).call(agent.id, { type: "harness_set", model });
        } else {
          told(new Error("the session's agent did not start"));
        }
      })
      .catch(told);
  } else {
    // the session's own model
  }
}
