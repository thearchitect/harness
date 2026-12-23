/**
 * harness - the host's side of harness's extension in the machine's browser
 * (packages/browser-extension, protocol/browser-extension.ts). While the host holds the browser it
 * keeps a browser session of its own for it (beside S, in `hub-session`: the next hub detaches it
 * if this one cannot), loads the extension unpacked from the app's copy (again at each link: a new
 * harness's replaces an earlier one's, the same id by its key), and attaches to the extension's
 * worker whenever it runs — never pausing it (a worker paused for a hub that crashed would hang).
 * On each attachment: the hub's binding (`harnessHub`), then `harness.connected(state)`, whose
 * answer is what the extension kept while no hub was there. Every message of the extension but an
 * answer is acknowledged; `status` goes to the browser's state, `set` to the hub.
 */

import type { ExtensionCommand, ExtensionMessage, ExtensionState, ExtensionStatus } from "#protocol/browser-extension.ts";
import type { Chrome, Message } from "./chrome.ts";
import { noteSession } from "./holder.ts";

type Log = (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;

export class ExtensionLink {
  private readonly chrome: Chrome;
  private readonly path: string;
  private readonly state: () => ExtensionState;
  private readonly told: (message: ExtensionMessage) => void;
  private readonly log: Log;
  private session: string | undefined;
  private id: string | undefined;
  /** The worker's session while it runs and is attached. */
  private worker: string | undefined;
  private stop: () => void = () => undefined;
  /** The extension's last word of the way (undefined: not told yet). */
  status: ExtensionStatus | undefined;
  private readonly changed: () => void;

  constructor(options: { chrome: Chrome; path: string; state: () => ExtensionState; told: (message: ExtensionMessage) => void; changed: () => void; log: Log }) {
    this.chrome = options.chrome;
    this.path = options.path;
    this.state = options.state;
    this.told = options.told;
    this.changed = options.changed;
    this.log = options.log;
  }

  /** The session made, the extension loaded, its worker attached to as it runs. */
  async start(home: string): Promise<void> {
    const { sessionId } = (await this.chrome.sendRoot("Target.attachToBrowserTarget")) as { sessionId: string };
    this.session = sessionId;
    this.chrome.ownSession(sessionId);
    noteSession(home, sessionId);
    this.stop = this.chrome.onSessionEvent((event) => void this.event(event));
    const { id } = (await this.chrome.send("Extensions.loadUnpacked", { path: this.path }, sessionId)) as { id: string };
    this.id = id;
    this.log("info", "browser_extension_loaded", { id });
    await this.chrome.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "service_worker" }] }, sessionId);
  }

  /** The hub's way changed: the extension told at once (if its worker sleeps, at its next start). */
  async apply(): Promise<void> {
    if (this.worker !== undefined) {
      await this.evaluate(this.worker, `harness.apply(${JSON.stringify(JSON.stringify(this.state()))})`);
    } else {
      // its next start's attachment gives it the state
    }
  }

  /** A command for the extension (tabs' groups, a tab loaded again): false when it is not linked or failed (its words in the log). */
  async command(asked: ExtensionCommand): Promise<boolean> {
    if (this.worker === undefined) {
      this.log("info", "browser_extension_asleep", { op: asked.op });
      return false;
    } else {
      const answer = JSON.parse((await this.evaluate(this.worker, `harness.command(${JSON.stringify(JSON.stringify(asked))})`)) as string) as { ok: boolean; error?: string };
      if (!answer.ok) {
        this.log("warn", "browser_extension_command_failed", { op: asked.op, error: answer.error ?? "" });
      } else {
        // done
      }
      return answer.ok;
    }
  }

  /** The host lets go: the extension told no hub is there, the session detached. */
  async close(): Promise<void> {
    this.stop();
    if (this.worker !== undefined && this.chrome.alive) {
      await this.evaluate(this.worker, "harness.disconnected()").catch(() => undefined);
    } else {
      // asleep, or the browser ended
    }
    if (this.session !== undefined && this.chrome.alive) {
      await this.chrome.sendRoot("Target.detachFromTarget", { sessionId: this.session }).catch(() => undefined);
    } else {
      // never made, or the browser ended
    }
  }

  private async event(event: Message): Promise<void> {
    const params = event.params ?? {};
    if (event.method === "Target.attachedToTarget" && event.sessionId === this.session) {
      const target = params.targetInfo as { url: string };
      const session = params.sessionId as string;
      if (this.id !== undefined && target.url.startsWith(`chrome-extension://${this.id}/`)) {
        await this.attached(session);
      } else {
        // another extension's worker: let go of at once
        await this.chrome.send("Target.detachFromTarget", { sessionId: session }, this.session).catch(() => undefined);
      }
    } else if (event.method === "Target.detachedFromTarget" && event.sessionId === this.session && params.sessionId === this.worker) {
      this.worker = undefined; // asleep: it is attached to again at its next start
    } else if (event.method === "Runtime.bindingCalled" && event.sessionId === this.worker && params.name === "harnessHub") {
      this.received(JSON.parse(params.payload as string) as ExtensionMessage);
    } else {
      // nothing of the link's
    }
  }

  private async attached(session: string): Promise<void> {
    this.worker = session;
    try {
      await this.chrome.send("Runtime.addBinding", { name: "harnessHub" }, session);
      // its script may not have run yet: waited for in the worker
      const answer = await this.evaluate(
        session,
        `(async () => { while (globalThis.harness === undefined) { await new Promise((resolve) => setTimeout(resolve, 10)); } return harness.connected(${JSON.stringify(JSON.stringify(this.state()))}); })()`,
      );
      const { kept, dropped } = JSON.parse(answer as string) as { kept: ExtensionMessage[]; dropped: number };
      this.log("info", "browser_extension_connected", { kept: kept.length, ...(dropped > 0 ? { dropped } : {}) });
      kept.forEach((message) => this.received(message));
    } catch (error) {
      this.log("warn", "browser_extension_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private received(message: ExtensionMessage): void {
    if (this.worker !== undefined) {
      void this.evaluate(this.worker, `harness.ack(${message.id})`).catch(() => undefined);
    } else {
      // asleep again: its wait for the answer ends by itself
    }
    switch (message.kind) {
      case "ping":
        break; // the acknowledgement is the answer
      case "status":
        this.status = message.status;
        this.log(message.status.controlledElsewhere !== undefined || message.status.error !== undefined ? "warn" : "info", "browser_extension_status", { ...message.status });
        this.changed();
        break;
      case "set":
      case "tabs":
      case "menu":
        this.told(message);
        break;
      default:
        throw new Error(`unknown message of the extension: ${JSON.stringify(message satisfies never)}`);
    }
  }

  private async evaluate(session: string, expression: string): Promise<unknown> {
    const answer = (await this.chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session)) as {
      result?: { value?: unknown };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (answer.exceptionDetails !== undefined) {
      throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? "the extension's worker failed");
    } else {
      return answer.result?.value;
    }
  }
}
