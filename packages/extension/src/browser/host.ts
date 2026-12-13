/**
 * harness - the browser host: a child of the hub, one per machine, that keeps the machine's
 * browsers (docs/operations/browser.md).
 *
 * - The machine's own browsers (shared.ts): `default` and the ones the operator made, each with its
 *   profile in browser/profiles/<id> and its name in browser/profiles.json (`browser-profiles`);
 *   the operator works in them, models with them.
 * - A session's own profiles (session.ts): in the session's workspace, headless until shown; one at
 *   a time per caller, closed when the caller is gone.
 * How they are run is profile-policy.ts's (chrome.ts runs them, attach.ts attaches Patchright for a call).
 *
 * The hub talks to it on fd 3 (protocol/browsers.ts): requests with ids, their answers, the list
 * after every change, and its log's records (source `browser`). One call at a time. Stopping the
 * host closes every browser it opened.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Socket } from "node:net";
import { BROWSER_PROFILES } from "#protocol/documents/kinds.ts";
import { browserNameProblem, DEFAULT_BROWSER, type HostRecord, type HostRequest } from "#protocol/browsers.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import type { BrowserCallArgs, BrowserList } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { Logger } from "#protocol/log.ts";
import { DocumentFile } from "#store/document-file.ts";
import { browserExecutable, canShowWindow, type Content, type Runtime } from "./browser.ts";
import { SessionBrowser } from "./session.ts";
import { SharedBrowser } from "./shared.ts";
import { readManifest } from "../deps.ts";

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
  /** macOS: the spawner the browsers run through (nix/browser-spawn.c). */
  spawner: string | undefined;
  headless: boolean;
  /** Whether Chrome can have its sandbox here (not inside a sandbox it cannot nest in). */
  sandbox: boolean;
  env: NodeJS.ProcessEnv;
  told: (list: BrowserList) => void;
  log: Runtime["log"];
  report: (problem: string) => void;
};

export class BrowserHost {
  private readonly home: string;
  private readonly options: HostOptions;
  private readonly headless: boolean;
  private readonly told: (list: BrowserList) => void;
  private readonly profiles: DocumentFile<typeof BROWSER_PROFILES.schema>;
  private readonly shared = new Map<string, SharedBrowser>();
  private readonly sessions = new Map<string, SessionBrowser>();
  private revision = 0;
  /** Each lane's last request: a browser's calls, a session's own profile's, the profiles' file, one at a time each. */
  private readonly lanes = new Map<string, Promise<unknown>>();

  constructor(options: HostOptions) {
    this.home = options.home;
    this.options = options;
    this.headless = options.headless;
    this.told = options.told;
    if (process.platform === "darwin" && options.spawner === undefined) {
      // a checkout without a bundle: the browsers answer to the app that started harness (the camera fails)
      options.log("warn", "browser_spawner_missing", {});
    } else {
      // the browsers answer for themselves, or the system has no such checks
    }
    this.profiles = new DocumentFile(BROWSER_PROFILES, layoutOf(options.home).browserProfiles, { report: (problem) => options.report(`${problem.path}: ${problem.problem} (${problem.detail})`) });
  }

  list(): BrowserList {
    const profiles = this.withDefault();
    return { revision: this.revision, browsers: profiles.map((profile) => ({ id: profile.id, name: profile.name, open: this.shared.get(profile.id)?.open ?? false })) };
  }

  /**
   * A request in its lane: one browser's calls wait for one another, not for another browser's or a
   * session's own profile's (a call ends within its limit: browser.ts CALL_LIMIT_MS).
   */
  handle(request: HostRequest): Promise<unknown> {
    switch (request.op) {
      case "list":
        return Promise.resolve(this.list());
      case "create":
        return this.inLane("profiles", async () => this.create(request.name));
      case "rename":
        return this.inLane("profiles", async () => this.rename(request.id, request.name));
      case "remove":
        return this.inLane("profiles", () => this.remove(request.id));
      case "open":
        return this.inLane(`browser:${request.name ?? DEFAULT_BROWSER}`, async () => {
          await this.browser(request.name ?? DEFAULT_BROWSER).front();
          return this.list();
        });
      case "call": {
        const args = request.args;
        const lane = args.profile !== undefined ? `session:${args.caller}` : `browser:${args.browser ?? DEFAULT_BROWSER}`;
        return this.inLane(lane, async () => ({ content: await this.call(args) }));
      }
      case "caller_gone":
        return this.inLane(`session:${request.caller}`, async () => {
          await this.callerGone(request.caller);
          return {};
        });
      default:
        return Promise.reject(new Error(`unknown request ${JSON.stringify(request satisfies never)}`));
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.shared.values(), ...this.sessions.values()].map((browser) => browser.close().catch(() => undefined)));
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

  /** The profiles, `default` among them whatever the file says. */
  private withDefault(): { id: string; name: string; created: number }[] {
    return this.withDefaultOf(this.profiles.read().profiles);
  }

  private changed(): void {
    this.revision += 1;
    this.told(this.list());
  }

  private create(name: string): BrowserList {
    this.profiles.update((current) => {
      const profiles = this.withDefaultOf(current.profiles);
      const problem = browserNameProblem(name, profiles.map((profile) => profile.name));
      if (problem !== undefined) {
        throw new Error(problem);
      } else {
        return { profiles: [...profiles, { id: randomUUID().slice(0, 8), name, created: Date.now() }] };
      }
    });
    this.changed();
    return this.list();
  }

  private rename(id: string, name: string): BrowserList {
    this.profiles.update((current) => {
      const profiles = this.withDefaultOf(current.profiles);
      const profile = profiles.find((candidate) => candidate.id === id);
      const problem = browserNameProblem(name, profiles.filter((candidate) => candidate.id !== id).map((candidate) => candidate.name));
      if (profile === undefined) {
        throw new Error(`no browser ${id}`);
      } else if (id === DEFAULT_BROWSER) {
        throw new Error("default keeps its name");
      } else if (problem !== undefined) {
        throw new Error(problem);
      } else {
        return { profiles: profiles.map((candidate) => (candidate.id === id ? { ...candidate, name } : candidate)) };
      }
    });
    this.changed();
    return this.list();
  }

  private async remove(id: string): Promise<BrowserList> {
    if (id === DEFAULT_BROWSER) {
      throw new Error("default stays");
    } else if (!this.withDefault().some((profile) => profile.id === id)) {
      throw new Error(`no browser ${id}`);
    } else {
      await this.shared.get(id)?.close();
      this.shared.delete(id);
      this.profiles.update((current) => ({ profiles: this.withDefaultOf(current.profiles).filter((profile) => profile.id !== id) }));
      rmSync(join(layoutOf(this.home).browserProfileDirs, id), { recursive: true, force: true });
      this.changed();
      return this.list();
    }
  }

  /** `default` first when a file lacks it (one written by hand). */
  private withDefaultOf(profiles: { id: string; name: string; created: number }[]): { id: string; name: string; created: number }[] {
    return profiles.some((profile) => profile.id === DEFAULT_BROWSER) ? profiles : [{ id: DEFAULT_BROWSER, name: DEFAULT_BROWSER, created: 0 }, ...profiles];
  }

  /** The machine's browser of a name, made ready to open (not opened). */
  private browser(name: string): SharedBrowser {
    const profile = this.withDefault().find((candidate) => candidate.name === name);
    if (profile === undefined) {
      throw new Error(`no browser ${name} on this machine (${this.withDefault().map((candidate) => candidate.name).join(", ")}): the operator makes browsers (/browser)`);
    } else {
      let browser = this.shared.get(profile.id);
      if (browser === undefined) {
        mkdirSync(layoutOf(this.home).browserProfileDirs, { recursive: true, mode: 0o700 });
        // the profile's own directory is made, seeded, when the browser first opens (profile-policy.ts)
        browser = new SharedBrowser(join(layoutOf(this.home).browserProfileDirs, profile.id), this.runtime(), () => this.changed());
        this.shared.set(profile.id, browser);
      } else {
        // made already
      }
      return browser;
    }
  }

  private async call(args: BrowserCallArgs): Promise<Content[]> {
    if (args.profile !== undefined && args.browser !== undefined) {
      throw new Error("a browser or a session's profile, not both");
    } else if (args.profile !== undefined) {
      return this.callIsolated(args, args.profile);
    } else {
      const browser = this.browser(args.browser ?? DEFAULT_BROWSER);
      switch (args.op) {
        case "run":
          if (args.script === undefined) {
            throw new Error("run needs a script");
          } else {
            return browser.run(args.caller, args.tab, args.url, args.script);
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

  private async callIsolated(args: BrowserCallArgs, profile: string): Promise<Content[]> {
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
          return browser.run(profile, args.url, args.script);
        }
      case "show":
        if (this.headless) {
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
        spawner: this.options.spawner,
        env: this.options.env,
        runDir: layoutOf(this.home).run,
        display: !this.headless,
        sandbox: this.options.sandbox,
        log: this.options.log,
      };
    } else {
      throw new Error(executable.problem);
    }
  }

  /** A caller is gone: its session's own browser closes; its tabs in the machine's browsers close (profile-policy.ts). */
  private async callerGone(caller: string): Promise<void> {
    await this.sessions.get(caller)?.close();
    this.sessions.delete(caller);
    await Promise.all([...this.shared.values()].map((browser) => browser.forget(caller)));
  }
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
  // the user's HARNESS_BROWSER, else the bundle's; the spawner and the fonts: the stands' HARNESS_BROWSER_SPAWN and
  // HARNESS_BROWSER_FONTS, else the bundle's
  const bundle = readManifest(process.env);
  const executable = browserExecutable({ ...process.env, HARNESS_BUNDLED_BROWSER: "manifest" in bundle ? bundle.manifest.bin.browser : undefined });
  const spawner = process.platform === "darwin" ? (process.env.HARNESS_BROWSER_SPAWN ?? ("manifest" in bundle ? bundle.manifest.bin.browserSpawn : undefined)) : undefined;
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
    // the browsers are listed, named and removed without a browser; one that opens needs it
    const host = new BrowserHost({
      home,
      executable: "path" in executable ? executable.path : { problem: executable.problem },
      spawner,
      headless: process.env[HEADLESS_ENV] === "1" || !canShowWindow(process.platform, process.env),
      sandbox: process.env[SANDBOX_ENV] !== "0",
      // the browsers' environment: the host's, without what is the host's own; fonts where the
      // system has no fontconfig (a server, a build's sandbox), without which Chrome aborts
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !["HARNESS_MANIFEST", "HARNESS_BROWSER_SPAWN", "HARNESS_BROWSER_FONTS", HEADLESS_ENV, SANDBOX_ENV].includes(key))),
        ...browserFonts(process.env, process.env.HARNESS_BROWSER_FONTS ?? ("manifest" in bundle ? bundle.manifest.bin.browserFonts : undefined)),
      },
      told: (list) => write({ event: "browsers", list }),
      log: (level, event, fields) => logger.log(level, event, fields),
      report: (problem) => logger.error("document_problem", { problem }),
    });
    const decoder = new LineDecoder();
    let stopping = false;
    const stop = (): void => {
      if (stopping) {
        return; // the channel's end and a SIGTERM: one stop
      } else {
        stopping = true;
        // the records written as the browsers closed (their ends in the log) reach the hub before the exit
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
          const { id, request } = decoded.record as { id: number; request: HostRequest };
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

