/**
 * harness - one Chrome process, run by harness itself (profile-policy.ts says with what): on the
 * protocol's pipe (`--remote-debugging-pipe`: fd 3 its input, fd 4 its output, messages ended by NUL)
 * — no debugging port, nothing else can reach it. On macOS through the spawner (nix/browser-spawn.c)
 * when the bundle has one: the browser answers to the privacy checks itself.
 *
 * The host speaks to it on the browser's session — the tabs found (discovery), made, closed,
 * activated, the browser closed — and, for a moment, on sessions of its own (a tab's visibility);
 * Patchright speaks through the relay (relay.ts). The host's own commands carry ids of their own
 * range: their answers stay here; every other message goes to the host's listeners and the relay.
 *
 * It runs in a session of processes of its own (`detached`): a signal to the hub's group — its service
 * stopped, a terminal's ctrl+c — never reaches it. The host alone ends it, by Chrome's own close;
 * the host gone without a word, its pipe breaks and Chrome ends by itself.
 *
 * Its end is the process's exit (not its pipe's: a helper of Chrome may keep the pipe open): a launch
 * that dies says so at once, with the end of what Chrome wrote; one that ends later is told (`onExit`).
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { Runtime } from "./browser.ts";
import { launchArgs, seed, type ProfileKind } from "./profile-policy.ts";

/** The host's command ids: far above any Patchright gives (it counts from 1). */
const OWN_IDS = 1_000_000_000;
/** How much of what Chrome writes on stderr is kept, to tell why it ended. */
const STDERR_KEPT = 4096;

export type Exit = { code: number | null; signal: NodeJS.Signals | null };

export type Launch = {
  executable: string;
  args: string[];
  /** macOS: the spawner the browser runs through; undefined: run directly. */
  spawner: string | undefined;
  env: NodeJS.ProcessEnv;
};

type Waiting = { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void };

/** A message of the protocol, parsed. */
export type Message = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: { message?: string } };

export class Chrome {
  readonly pid: number | undefined;
  private readonly process: ChildProcess;
  private readonly input: Writable;
  private exited: Exit | undefined;
  private readonly exitListeners = new Set<(exit: Exit) => void>();
  /** Messages not answered to the host: the relay's, while one is open. */
  private relay: ((message: Message, raw: string) => void) | undefined;
  /** The host's listeners of events on the browser's session. */
  private readonly eventListeners = new Set<(event: Message) => void>();
  private readonly waiting = new Map<number, Waiting>();
  private counter = OWN_IDS;
  private stderr = "";

  private constructor(child: ChildProcess) {
    this.process = child;
    this.pid = child.pid;
    this.input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    let pending = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      pending += chunk;
      let end = pending.indexOf("\0");
      while (end >= 0) {
        this.received(pending.slice(0, end));
        pending = pending.slice(end + 1);
        end = pending.indexOf("\0");
      }
    });
    output.on("error", () => undefined); // its end is the process's
    this.input.on("error", () => undefined);
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-STDERR_KEPT);
    });
    child.on("exit", (code, signal) => {
      this.exited = { code, signal };
      for (const waiting of this.waiting.values()) {
        waiting.reject(new Error(`the browser ended (${describeExit(this.exited)})`));
      }
      this.waiting.clear();
      for (const listener of this.exitListeners) {
        listener(this.exited);
      }
    });
  }

  /** Starts Chrome and waits until it answers on the pipe; one that exits before is an error at once, with why. */
  static async launch(launch: Launch): Promise<Chrome> {
    const [command, args] = launch.spawner !== undefined ? [launch.spawner, [launch.executable, ...launch.args]] : [launch.executable, launch.args];
    const child = spawn(command, args, { env: launch.env, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], detached: true });
    const chrome = new Chrome(child);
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

  /** Running and not closing: a browser being closed is no browser to work in (its end is waited for). */
  get alive(): boolean {
    return this.exited === undefined && !this.closing;
  }

  private closing = false;

  /** Told once when the process ends (at once when it has). */
  onExit(listener: (exit: Exit) => void): void {
    if (this.exited !== undefined) {
      listener(this.exited);
    } else {
      this.exitListeners.add(listener);
    }
  }

  /** A command of the host on the browser's session (or a session of its own); its answer, or the error Chrome gave. */
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.exited !== undefined) {
      return Promise.reject(new Error(`the browser ended (${describeExit(this.exited)})`));
    } else {
      this.counter += 1;
      const id = this.counter;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId !== undefined ? { sessionId } : {}) })}\0`);
      });
    }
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
        if (this.exited === undefined) {
          this.input.write(`${message}\0`);
        } else {
          // the browser ended: the relay is told by its exit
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

  /** Ends the process now (the host's own end). */
  kill(): void {
    if (this.exited === undefined) {
      this.process.kill("SIGTERM");
    } else {
      // ended already
    }
  }

  /** What Chrome wrote last, for an error. */
  stderrTail(): string {
    const tail = this.stderr.trim();
    return tail === "" ? "" : `\n${tail.split("\n").slice(-12).join("\n")}`;
  }

  private received(raw: string): void {
    const message = JSON.parse(raw) as Message;
    const own = message.id !== undefined && message.id > OWN_IDS ? this.waiting.get(message.id) : undefined;
    if (own !== undefined && message.id !== undefined) {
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
      this.relay?.(message, raw);
    }
  }
}

/**
 * A profile's browser as its kind's policy has it (seeded when new), at `url` when given: in a window
 * when one is asked for and a screen is there now, else headless; its launch and its end in the log.
 */
export async function launchProfile(kind: ProfileKind, dir: string, options: { window: boolean; url?: string; userAgent?: string }, runtime: Runtime): Promise<Chrome> {
  const seeded = seed(kind, dir);
  const screen = options.window ? await runtime.screen() : undefined;
  const window = screen !== undefined;
  const proxy = runtime.proxy(kind);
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
  return exit.signal !== null ? `signal ${exit.signal}` : `exit ${String(exit.code)}`;
}
