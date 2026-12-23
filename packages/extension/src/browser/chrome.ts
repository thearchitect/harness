/**
 * harness - one Chrome, run by harness itself (profile-policy.ts says with what), spoken to on the
 * protocol's pipe (`--remote-debugging-pipe`: fd 3 its input, fd 4 its output, messages ended by NUL)
 * — no debugging port, nothing else can reach it. Two ways to the pipe:
 * - `launch`: Chrome a child of the host, the pipe the host's (a session's own browser): the host
 *   gone without a word, its pipe breaks and Chrome ends by itself. On macOS through the holder's
 *   `--spawn` (nix/browser-holder.c): the browser answers to the privacy checks itself. It runs in a
 *   session of processes of its own (`detached`): a signal to the hub's group never reaches it.
 * - `attach`: Chrome its holder's (the machine's browser, holder.ts), the pipe reached through the
 *   holder's socket; the host lets go of it and Chrome stays.
 *
 * The host speaks to it on the browser's session — the tabs found (discovery), made, closed,
 * activated — and, for a moment, on sessions of its own (a tab's visibility); Patchright speaks
 * through the relay (relay.ts). On a held browser the browser's session is the host's own session
 * of the browser target (`useBrowserSession`, S): every message without a session goes in S, and
 * what Chrome says in S comes out as the browser's — so another hub's S, left behind, is detached
 * whole by the next. The host's own commands carry ids of their own range: their answers stay
 * here; every other message goes to the host's listeners and the relay.
 *
 * Its end: a launched one's, the process's exit (not its pipe's: a helper of Chrome may keep the
 * pipe open) — a launch that dies says so at once, with the end of what Chrome wrote; a held one's,
 * its holder's socket ending (Chrome ended, or the host let go: `released`). Told once (`onExit`).
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import type { Runtime } from "./browser.ts";
import { launchArgs, seed, type ProfileKind } from "./profile-policy.ts";

/** The host's command ids: far above any Patchright gives (it counts from 1). */
const OWN_IDS = 1_000_000_000;
/** How much of what Chrome writes on stderr is kept, to tell why it ended. */
const STDERR_KEPT = 4096;

/** How Chrome's pipe ended: its process's exit; a held one's socket (`held`), the host's own letting go (`released`). */
export type Exit = { code: number | null; signal: NodeJS.Signals | null; held?: true; released?: true };

export type Launch = {
  executable: string;
  args: string[];
  /** macOS: the holder the browser is spawned through (`--spawn`); undefined: run directly. */
  spawner: string | undefined;
  env: NodeJS.ProcessEnv;
};

type Waiting = { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void };

/** A message of the protocol, parsed. */
export type Message = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: { message?: string } };

export class Chrome {
  readonly pid: number | undefined;
  private readonly write: (message: string) => void;
  private readonly letGo: () => void;
  private exited: Exit | undefined;
  private readonly exitListeners = new Set<(exit: Exit) => void>();
  /** Messages not answered to the host: the relay's, while one is open. */
  private relay: ((message: Message, raw: string) => void) | undefined;
  /** The host's listeners of events on the browser's session. */
  private readonly eventListeners = new Set<(event: Message) => void>();
  private readonly waiting = new Map<number, Waiting>();
  private counter = OWN_IDS;
  private stderr = "";
  private pending = "";
  private closing = false;
  private releasing = false;
  /** The host's own session of the browser target (a held browser's): the browser's session here. */
  private browserSession: string | undefined;
  /** Sessions of the host's own besides it (the extension's link), and the ones attached in them: never the relay's. */
  private readonly ownSessions = new Set<string>();
  private readonly sessionListeners = new Set<(event: Message) => void>();

  private constructor(pid: number | undefined, write: (message: string) => void, letGo: () => void) {
    this.pid = pid;
    this.write = write;
    this.letGo = letGo;
  }

  /** Starts Chrome and waits until it answers on the pipe; one that exits before is an error at once, with why. */
  static async launch(launch: Launch): Promise<Chrome> {
    const [command, args] = launch.spawner !== undefined ? [launch.spawner, ["--spawn", launch.executable, ...launch.args]] : [launch.executable, launch.args];
    const child = spawn(command, args, { env: launch.env, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], detached: true });
    const input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    const chrome = new Chrome(
      child.pid,
      (message) => input.write(`${message}\0`),
      () => (child as ChildProcess).kill("SIGTERM"),
    );
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => chrome.feed(chunk));
    output.on("error", () => undefined); // its end is the process's
    input.on("error", () => undefined);
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      chrome.stderr = `${chrome.stderr}${chunk}`.slice(-STDERR_KEPT);
    });
    child.on("exit", (code, signal) => chrome.ended({ code, signal }));
    const started = new Promise<void>((resolve, reject) => {
      child.once("error", (error) => reject(new Error(`${command} did not start: ${error.message}`)));
      child.once("spawn", () => resolve());
    });
    await started;
    try {
      await chrome.send("Browser.getVersion");
      return chrome;
    } catch (error) {
      throw new Error(`the browser did not start: ${error instanceof Error ? error.message : String(error)}${chrome.stderrTail()}`);
    }
  }

  /** Chrome through its holder's socket (connected): its pipe ends with the socket. */
  static attach(socket: Socket, pid: number | undefined): Chrome {
    const chrome = new Chrome(
      pid,
      (message) => socket.write(`${message}\0`),
      () => socket.end(),
    );
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => chrome.feed(chunk));
    socket.on("error", () => undefined); // its end follows
    socket.on("close", () => chrome.ended({ code: null, signal: null, held: true, ...(chrome.releasing ? { released: true as const } : {}) }));
    return chrome;
  }

  /** Running and not closing: a browser being closed is no browser to work in (its end is waited for). */
  get alive(): boolean {
    return this.exited === undefined && !this.closing && !this.releasing;
  }

  /** Told once when the pipe ends (at once when it has). */
  onExit(listener: (exit: Exit) => void): void {
    if (this.exited !== undefined) {
      listener(this.exited);
    } else {
      this.exitListeners.add(listener);
    }
  }

  /** The host's own session of the browser target, from now on the browser's session here (a held browser's). */
  useBrowserSession(sessionId: string): void {
    this.browserSession = sessionId;
  }

  /** A command of the host on the browser's session (or a session of its own); its answer, or the error Chrome gave. */
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.exited !== undefined) {
      return Promise.reject(new Error(`the browser ended (${describeExit(this.exited)})`));
    } else {
      this.counter += 1;
      const id = this.counter;
      const session = sessionId ?? this.browserSession;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        this.write(JSON.stringify({ id, method, params, ...(session !== undefined ? { sessionId: session } : {}) }));
      });
    }
  }

  /** A command on the browser target itself, outside the browser's session (attaching to it, detaching another's). */
  sendRoot(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.exited !== undefined) {
      return Promise.reject(new Error(`the browser ended (${describeExit(this.exited)})`));
    } else {
      this.counter += 1;
      const id = this.counter;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        this.write(JSON.stringify({ id, method, params }));
      });
    }
  }

  /** A session of the host's own: what Chrome says in it, and in what attaches in it, goes to `onSessionEvent` alone. */
  ownSession(sessionId: string): void {
    this.ownSessions.add(sessionId);
  }

  /** The host's listener of the events of its own sessions; returns how to stop it. */
  onSessionEvent(listener: (event: Message) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  /** The host's listener of the events on the browser's session; returns how to stop it. */
  onEvent(listener: (event: Message) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** The relay's side: its messages to Chrome, Chrome's (but the host's answers) to it. Returns how to end it. */
  connect(relay: (message: Message, raw: string) => void): { write: (message: string) => void; end: () => void } {
    this.relay = relay;
    return {
      write: (message) => {
        if (this.exited !== undefined) {
          // the browser ended: the relay is told by its exit
        } else if (this.browserSession !== undefined) {
          // the relay's browser is the browser's session
          const parsed = JSON.parse(message) as Message;
          this.write(parsed.sessionId === undefined ? JSON.stringify({ ...parsed, sessionId: this.browserSession }) : message);
        } else {
          this.write(message);
        }
      },
      end: () => {
        if (this.relay === relay) {
          this.relay = undefined;
        } else {
          // another relay's turn already
        }
      },
    };
  }

  /** Closes the browser (Chrome's own close: it saves the session) and waits for its end. */
  async close(): Promise<void> {
    if (this.exited !== undefined) {
      return; // ended already
    } else {
      const ended = new Promise<void>((resolve) => this.onExit(() => resolve()));
      if (!this.closing) {
        this.closing = true;
        // the answer may not come before the end: the end is what is waited for
        this.send("Browser.close").catch(() => undefined);
      } else {
        // closing already: its end is waited for
      }
      await ended;
    }
  }

  /** Lets go of a held browser (it stays, its holder's): the socket closed, its end waited for. */
  async release(): Promise<void> {
    if (this.exited !== undefined) {
      return; // gone already
    } else {
      const ended = new Promise<void>((resolve) => this.onExit(() => resolve()));
      this.releasing = true;
      this.letGo();
      await ended;
    }
  }

  /** Ends a launched process now (the host's own end). */
  kill(): void {
    if (this.exited === undefined) {
      this.letGo();
    } else {
      // ended already
    }
  }

  /** What Chrome wrote last, for an error. */
  stderrTail(): string {
    const tail = this.stderr.trim();
    return tail === "" ? "" : `\n${tail.split("\n").slice(-12).join("\n")}`;
  }

  private feed(chunk: string): void {
    this.pending += chunk;
    let end = this.pending.indexOf("\0");
    while (end >= 0) {
      this.received(this.pending.slice(0, end));
      this.pending = this.pending.slice(end + 1);
      end = this.pending.indexOf("\0");
    }
  }

  private ended(exit: Exit): void {
    if (this.exited !== undefined) {
      return; // told already
    } else {
      this.exited = exit;
      for (const waiting of this.waiting.values()) {
        waiting.reject(new Error(`the browser ended (${describeExit(exit)})`));
      }
      this.waiting.clear();
      for (const listener of this.exitListeners) {
        listener(exit);
      }
    }
  }

  private received(raw: string): void {
    const parsed = JSON.parse(raw) as Message;
    // what Chrome says in the browser's session is the browser's
    const inBrowserSession = this.browserSession !== undefined && parsed.sessionId === this.browserSession;
    const message = inBrowserSession ? { ...parsed, sessionId: undefined } : parsed;
    const own = message.id !== undefined && message.id > OWN_IDS ? this.waiting.get(message.id) : undefined;
    if (own === undefined && message.sessionId !== undefined && this.ownSessions.has(message.sessionId)) {
      if (message.method === "Target.attachedToTarget") {
        this.ownSessions.add((message.params as { sessionId: string }).sessionId);
      } else {
        // another event of its own
      }
      for (const listener of this.sessionListeners) {
        listener(message);
      }
    } else if (own !== undefined && message.id !== undefined) {
      this.waiting.delete(message.id);
      if (message.error !== undefined) {
        own.reject(new Error(message.error.message ?? "the browser refused"));
      } else {
        own.resolve((message.result as Record<string, unknown> | undefined) ?? {});
      }
    } else {
      if (message.method !== undefined && message.sessionId === undefined) {
        for (const listener of this.eventListeners) {
          listener(message);
        }
      } else {
        // a session's message, or an answer to Patchright: the relay's
      }
      if (inBrowserSession) {
        const { sessionId: _session, ...browserLevel } = parsed;
        this.relay?.(message, JSON.stringify(browserLevel));
      } else {
        this.relay?.(message, raw);
      }
    }
  }
}

/**
 * A session's own profile's browser as its kind's policy has it (seeded when new), at `url` when
 * given: in a window when one is asked for and a screen is there now, else headless; its launch and
 * its end in the log.
 */
export async function launchProfile(kind: ProfileKind, dir: string, options: { window: boolean; url?: string; userAgent?: string }, runtime: Runtime): Promise<Chrome> {
  const seeded = seed(kind, dir);
  const screen = options.window ? await runtime.screen() : undefined;
  const window = screen !== undefined;
  const proxy = runtime.sessionProxy();
  const args = launchArgs(kind, { dir, window, platform: process.platform, sandbox: runtime.sandbox, ...(proxy !== undefined ? { proxy } : {}), ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}) });
  const chrome = await Chrome.launch({ executable: runtime.executable, spawner: runtime.spawner, env: { ...runtime.env, ...screen?.env }, args: [...args, ...(options.url !== undefined ? [options.url] : [])] });
  runtime.log("info", "browser_launch", { kind, dir, pid: chrome.pid, window, ...(options.window && !window ? { headless: "no screen now" } : {}), ...(seeded !== undefined ? { seeded } : {}), proxied: proxy !== undefined, spawner: runtime.spawner !== undefined });
  // an end that is no close: what Chrome wrote last says why
  chrome.onExit((exit) => runtime.log(exit.code === 0 ? "info" : "warn", "browser_exit", { kind, dir, ...exit, ...(exit.code !== 0 ? { stderr: chrome.stderrTail().trim() } : {}) }));
  return chrome;
}

/**
 * Closes a browser and what is attached to it: Chrome is told first, so an attachment that does not
 * let go never keeps it open; each step in the log, for a close that hangs.
 */
export async function closeBrowser(dir: string, chrome: Pick<Chrome, "close"> | undefined, link: { close(): Promise<unknown> } | undefined, runtime: Pick<Runtime, "log">): Promise<void> {
  const step = (name: string): void => runtime.log("info", "browser_close", { browser: dir, step: name });
  if (chrome === undefined) {
    return; // not open
  } else {
    const closed = chrome.close();
    step("asked");
    await closed;
    step("ended");
    await link?.close();
    step("detached");
  }
}

export function describeExit(exit: Exit): string {
  return exit.released === true ? "let go" : exit.held === true ? "its holder's channel closed" : exit.signal !== null ? `signal ${exit.signal}` : `exit ${String(exit.code)}`;
}
