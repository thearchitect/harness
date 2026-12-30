/**
 * harness - the browser host: a child of the hub, one per machine, that keeps the machine's
 * browsers (docs/operations/browser.md).
 *
 * - The machine's browser (shared.ts): one profile, browser/profile; the operator works in it,
 *   models with them. Held by its holder (holder.ts): it outlives the host and its hub.
 * - A session's own profiles (session.ts): in the session's workspace, headless until shown; one at
 *   a time per caller, closed when the caller is gone.
 * How they are run is profile-policy.ts's (chrome.ts runs them, attach.ts attaches Patchright for a call).
 *
 * The hub talks to it on fd 3 (protocol/browsers.ts): requests with ids, their answers, and its
 * log's records (source `browser`). The machine's browser takes one call at a time. Stopping the
 * host closes the sessions' own browsers (Chrome's own close: it keeps its session) and lets go of
 * the machine's, the models' tabs in it closed.
 */

import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Socket } from "node:net";
import { appPath } from "#protocol/app-root.ts";
import type { ExtensionMessage } from "#protocol/browser-extension.ts";
import type { BrowserProxies, BrowserRunning, HostRecord, HostRequest, SentItem } from "#protocol/browsers.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import type { BrowserCallArgs } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { Logger } from "#protocol/log.ts";
import { browserExecutable, screenNow, ScriptSecrets, type Content, type Runtime } from "./browser.ts";
import { SessionBrowser } from "./session.ts";
import { SharedBrowser } from "./shared.ts";
import { holderExecutable } from "./holder.ts";
import { readManifest } from "#protocol/manifest.ts";

/** Forces the machine's browsers headless (the tests' stands, which show no windows). */
export const HEADLESS_ENV = "HARNESS_BROWSER_HEADLESS";
/**
 * `0`: Chrome runs without its sandbox here — the process runs inside a sandbox of its own that
 * Chrome's cannot nest in (a Nix build's, where the tests run; a container's).
 */
export const SANDBOX_ENV = "HARNESS_BROWSER_SANDBOX";

export type HostOptions = {
  home: string;
  /** The browser to run, or why there is none (said when one would open). */
  executable: string | { problem: string };
  /** The holder of the machine's browser (nix/browser-holder.c; on macOS a session's own browser is spawned through it too). */
  holder: string | undefined;
  /** Where a window can be shown now; undefined: headless (browser.ts screenNow). */
  screen: Runtime["screen"];
  /** Whether Chrome can have its sandbox here (not inside a sandbox it cannot nest in). */
  sandbox: boolean;
  env: NodeJS.ProcessEnv;
  log: Runtime["log"];
  /** The machine's browser opened, or (undefined) ended. */
  running: (browser: BrowserRunning | undefined) => void;
  /** harness's extension of the machine's browser, built (undefined: none here). */
  extension: string | undefined;
  /** A message of the extension for the hub. */
  extensionMessage: (message: ExtensionMessage) => void;
  sent: (items: SentItem[]) => void;
};

/** The way before the hub said any (a request always carries it): Chrome's own. */
const NO_WAY = { remote: { enabled: false }, browser: false, webrtc: true } as const;

export class BrowserHost {
  private readonly home: string;
  private readonly options: HostOptions;
  /** The gateway as a browser opened now reaches it (the hub's last word: protocol/browsers.ts HostRequest). */
  proxies: BrowserProxies | undefined;
  /** The machine's browser, made at its first use (not opened). */
  private shared: SharedBrowser | undefined;
  private readonly sessions = new Map<string, SessionBrowser>();
  /** Each lane's last request: the machine's browser's calls, a session's own profile's, one at a time each. */
  private readonly lanes = new Map<string, Promise<unknown>>();

  constructor(options: HostOptions) {
    this.home = options.home;
    this.options = options;
    if (options.holder === undefined) {
      // a checkout without a bundle: no machine's browser (a session's own runs, on macOS answering to the app that started harness)
      options.log("warn", "browser_holder_missing", {});
    } else {
      // the machine's browser is held; the browsers answer for themselves, or the system has no such checks
    }
  }

  /**
   * A request in its lane: the machine's browser's calls wait for one another, not for a session's
   * own profile's (a call ends within its limit: browser.ts CALL_LIMIT_MS).
   */
  handle(request: HostRequest): Promise<unknown> {
    switch (request.op) {
      case "open":
        return this.inLane("browser", async () => {
          await this.browser().front(request.url);
          return {};
        });
      case "call": {
        const args = request.args;
        if (args.profile === undefined && request.title !== undefined) {
          this.browser().name(args.caller, request.title);
        } else {
          // a session's own profile, or a caller the hub has no name of
        }
        const lane = args.profile !== undefined ? `session:${args.caller}` : "browser";
        // the session's secrets the script names: filled in, taken, never in what comes back
        const secrets = new ScriptSecrets(args.secretValues ?? {});
        return this.inLane(lane, async () => {
          const content = secrets.mask(await this.call(args, secrets));
          return Object.keys(secrets.taken).length > 0 ? { content, secretsTaken: secrets.taken } : { content };
        });
      }
      case "caller_gone":
        return this.inLane(`session:${request.caller}`, async () => {
          await this.callerGone(request.caller);
          return {};
        });
      case "adopt":
        return this.inLane("browser", async () => ({ held: await this.browser().adopt() }));
      case "configure":
        // the ways are this request's (taken before it): the machine's browser's proxy is told now
        this.shared?.configureProxy();
        return Promise.resolve({});
      case "notice":
        // shown when it is: a browser not running has no window to show it in
        return (this.shared?.notice(request.text) ?? Promise.resolve()).then(() => ({}));
      default:
        return Promise.reject(new Error(`unknown request ${JSON.stringify(request satisfies never)}`));
    }
  }

  async close(): Promise<void> {
    await Promise.all([...(this.shared !== undefined ? [this.shared] : []), ...this.sessions.values()].map((browser) => browser.close().catch(() => undefined)));
  }

  private inLane<T>(lane: string, work: () => Promise<T>): Promise<T> {
    const before = this.lanes.get(lane) ?? Promise.resolve();
    const result = before.then(work, work);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.lanes.set(lane, settled);
    // a lane with nothing after it is forgotten
    void settled.then(() => (this.lanes.get(lane) === settled ? this.lanes.delete(lane) : undefined));
    return result;
  }

  /** The machine's browser, made ready to open (not opened). */
  private browser(): SharedBrowser {
    if (this.shared === undefined) {
      const profile = layoutOf(this.home).browserProfile;
      mkdirSync(dirname(profile), { recursive: true, mode: 0o700 });
      // the profile's own directory is made, seeded, when the browser first opens (profile-policy.ts)
      this.shared = new SharedBrowser(profile, this.runtime(), this.options.running);
    } else {
      // made already
    }
    return this.shared;
  }

  private async call(args: BrowserCallArgs, secrets: ScriptSecrets): Promise<Content[]> {
    if (args.profile !== undefined) {
      return this.callIsolated(args, args.profile, secrets);
    } else {
      const browser = this.browser();
      switch (args.op) {
        case "run":
          if (args.script === undefined) {
            throw new Error("run needs a script");
          } else {
            return browser.run(args.caller, args.tab, args.url, args.script, secrets);
          }
        case "show":
          return browser.show(args.caller, args.tab, args.url);
        case "tabs":
          return browser.tabs(args.caller);
        default:
          throw new Error(`unknown call ${JSON.stringify(args.op satisfies never)}`);
      }
    }
  }

  private async callIsolated(args: BrowserCallArgs, profile: string, secrets: ScriptSecrets): Promise<Content[]> {
    let browser = this.sessions.get(args.caller);
    if (browser === undefined) {
      browser = new SessionBrowser(this.runtime());
      this.sessions.set(args.caller, browser);
    } else {
      // the caller's
    }
    switch (args.op) {
      case "run":
        if (args.script === undefined) {
          throw new Error("run needs a script");
        } else {
          return browser.run(profile, args.url, args.script, secrets);
        }
      case "show":
        if ((await this.options.screen()) === undefined) {
          throw new Error("no display: a window cannot be shown here");
        } else {
          return [{ type: "text", text: await browser.show(profile, args.url) }];
        }
      case "tabs":
        throw new Error("a session's profile has one page: run works on it");
      default:
        throw new Error(`unknown call ${JSON.stringify(args.op satisfies never)}`);
    }
  }

  /** How the browsers run here; why none can, as the error of what would open one. */
  private runtime(): Runtime {
    const executable = this.options.executable;
    if (typeof executable === "string") {
      return {
        executable,
        home: this.home,
        holder: this.options.holder,
        spawner: process.platform === "darwin" ? this.options.holder : undefined,
        env: this.options.env,
        runDir: layoutOf(this.home).run,
        screen: this.options.screen,
        sandbox: this.options.sandbox,
        sessionProxy: () => this.proxies?.session,
        browserProxy: () => (this.proxies?.remote !== undefined ? { remote: this.proxies.remote } : {}),
        browserWay: () => this.proxies?.way ?? NO_WAY,
        extension: this.options.extension,
        extensionMessage: this.options.extensionMessage,
        sent: this.options.sent,
        log: this.options.log,
      };
    } else {
      throw new Error(executable.problem);
    }
  }

  /** A caller is gone: its session's own browser closes; its tabs in the machine's browser close (profile-policy.ts). */
  private async callerGone(caller: string): Promise<void> {
    await this.sessions.get(caller)?.close();
    this.sessions.delete(caller);
    await this.shared?.forget(caller);
  }
}

/** The extension to load: the stand's, the bundle's app's own copy, else the checkout's from the manifest. */
export function extensionDirectory(env: NodeJS.ProcessEnv, manifestExtension: string | undefined): string | undefined {
  const own = appPath("browser-extension");
  return env.HARNESS_BROWSER_EXTENSION ?? (existsSync(own) ? own : manifestExtension);
}

/** FONTCONFIG_FILE for the browsers when nothing names a fontconfig and the system has none. */
export function browserFonts(env: NodeJS.ProcessEnv, bundled: string | undefined, systemConfig = "/etc/fonts/fonts.conf"): { FONTCONFIG_FILE?: string } {
  if (env.FONTCONFIG_FILE !== undefined || bundled === undefined || existsSync(systemConfig)) {
    return {}; // named, nothing bundled (macOS), or the system's
  } else {
    return { FONTCONFIG_FILE: bundled };
  }
}

/** The host as a process (its entry: host-main.ts): its hub on fd 3. */
export function runBrowserHost(): void {
  const home = process.env.HARNESS_HOME;
  // the user's HARNESS_BROWSER, else the bundle's; the holder and the fonts: the stands' HARNESS_BROWSER_HOLDER and
  // HARNESS_BROWSER_FONTS, else the bundle's
  const bundle = readManifest(process.env);
  const executable = browserExecutable({ ...process.env, HARNESS_BUNDLED_BROWSER: "manifest" in bundle ? bundle.manifest.bin.browser : undefined });
  const holder = holderExecutable(process.env, "manifest" in bundle ? bundle.manifest.bin.browserHolder : undefined);
  const channel = new Socket({ fd: 3, readable: true, writable: true, allowHalfOpen: true });
  const write = (record: HostRecord): void => {
    if (channel.writable) {
      channel.write(encodeRecord(record));
    } else {
      process.stderr.write(`[browser-host] a record after the channel closed: ${JSON.stringify(record).slice(0, 200)}\n`);
    }
  };
  if (home === undefined) {
    process.stderr.write("[browser-host] no HARNESS_HOME\n");
    process.exit(1);
  } else {
    // the host's log: records for the hub's log (source `browser`)
    const logger = new Logger("browser", (record) => write({ log: record }));
    // the host runs without a browser; one that opens needs it
    const host = new BrowserHost({
      home,
      executable: "path" in executable ? executable.path : { problem: executable.problem },
      holder,
      screen: process.env[HEADLESS_ENV] === "1" ? async () => undefined : () => screenNow(process.platform, process.env, process.getuid?.() ?? 0),
      sandbox: process.env[SANDBOX_ENV] !== "0",
      // the browsers' environment: the host's, without what is the host's own; fonts where the
      // system has no fontconfig (a server, a build's sandbox), without which Chrome aborts
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !["HARNESS_MANIFEST", "HARNESS_BROWSER_HOLDER", "HARNESS_BROWSER_EXTENSION", "HARNESS_BROWSER_FONTS", HEADLESS_ENV, SANDBOX_ENV].includes(key))),
        ...browserFonts(process.env, process.env.HARNESS_BROWSER_FONTS ?? ("manifest" in bundle ? bundle.manifest.bin.browserFonts : undefined)),
      },
      log: (level, event, fields) => logger.log(level, event, fields),
      running: (browser) => write({ browser: browser ?? null }),
      extension: extensionDirectory(process.env, "manifest" in bundle ? bundle.manifest.bin.browserExtension : undefined),
      extensionMessage: (message) => write({ extension: message }),
      sent: (items) => write({ sent: items }),
    });
    const decoder = new LineDecoder();
    let stopping = false;
    const stop = (): void => {
      if (stopping) {
        return; // the channel's end and a SIGTERM: one stop
      } else {
        stopping = true;
        // the records written as the browsers closed or were let go of reach the hub before the exit
        void host
          .close()
          .catch((error: unknown) => process.stderr.write(`[browser-host] closing the browsers failed: ${String(error)}\n`))
          .finally(() => (channel.writable ? channel.end(() => process.exit(0)) : process.exit(0)));
      }
    };
    channel.on("data", (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) {
        const decoded = decodeRecord(line);
        if (!decoded.ok) {
          process.stderr.write(`[browser-host] malformed request: ${decoded.error}\n`);
        } else {
          const { id, request, proxies } = decoded.record as { id: number; request: HostRequest; proxies: BrowserProxies };
          host.proxies = proxies;
          host.handle(request).then(
            (data) => write({ id, ok: true, data }),
            (error: unknown) => write({ id, ok: false, error: error instanceof Error ? error.message : String(error) }),
          );
        }
      }
    });
    channel.on("end", stop);
    channel.on("error", stop);
    process.on("SIGTERM", stop);
  }
}

