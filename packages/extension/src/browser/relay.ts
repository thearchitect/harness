/**
 * harness - Patchright's way into a browser harness runs (chrome.ts): a WebSocket endpoint on a unix
 * socket (0600, the user's alone: no port, no token) whose one connection is passed into the
 * browser's pipe.
 *
 * Two modes (profile-policy.ts `attachment`):
 * - `all`: everything passes, as if Patchright had launched the browser (a session's own profile);
 * - `chosen`: Patchright sees the tabs the host shows it, and no other (the browsers the operator
 *   works in). Its auto-attaching to every tab (`Target.setAutoAttach` of the browser's session) is
 *   answered here and not passed on; a tab is shown by the host (`show`: Chrome attaches it, and the
 *   `Target.attachedToTarget` goes to Patchright) and taken back (`hide`: detached, the
 *   `Target.detachedFromTarget` goes to Patchright). A tab Patchright makes (`Target.createTarget`,
 *   `context.newPage()`) is made by the host (`create`), which shows it. The host's own sessions (a
 *   tab's visibility) never reach Patchright. Playwright's own relay of its extension does the same
 *   (patchright-core, ExtensionProtocolV2).
 * `Browser.close` closes the browser itself (`all`; a session's own browser closed on request) and
 * is refused for the operator's (`chosen`). When the connection closes, what Patchright attached is
 * detached: no tab keeps a debugger.
 */

import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { Chrome, Message } from "./chrome.ts";

export type AttachmentMode = "all" | "chosen";

/** The host's answer to a tab Patchright makes: its target, shown to Patchright. */
export type CreateTarget = (params: Record<string, unknown>) => Promise<string>;

export class Relay {
  readonly endpoint: string;
  private readonly socket: string;
  private readonly chrome: Chrome;
  private readonly mode: AttachmentMode;
  private readonly create: CreateTarget;
  private readonly server: ReturnType<typeof createServer>;
  private readonly wss: WebSocketServer;
  private client: WebSocket | undefined;
  private link: { write: (message: string) => void; end: () => void } | undefined;
  /** Patchright's commands not answered yet, by its ids: what each asked, and on which session. */
  private readonly pending = new Map<number, { method: string; sessionId?: string }>();
  /** Patchright's sessions, by the target each is of (a frame's session: its own target). */
  private readonly sessions = new Map<string, string>();
  /** Targets whose next attachment is Patchright's (shown by the host, or asked by Patchright itself). */
  private readonly expected = new Set<string>();
  private closed: Promise<void> = Promise.resolve();

  private constructor(chrome: Chrome, socket: string, mode: AttachmentMode, create: CreateTarget) {
    this.chrome = chrome;
    this.socket = socket;
    this.mode = mode;
    this.create = create;
    this.endpoint = `ws+unix://${socket}:/cdp`;
    this.server = createServer((_request, response) => {
      response.statusCode = 404;
      response.end();
    });
    this.wss = new WebSocketServer({ server: this.server, maxPayload: 256 * 1024 * 1024 });
    this.wss.on("connection", (client) => this.accept(client));
  }

  /** A relay listening on `socket` (the user's run directory). */
  static async open(chrome: Chrome, socket: string, mode: AttachmentMode, create: CreateTarget): Promise<Relay> {
    rmSync(socket, { force: true });
    const relay = new Relay(chrome, socket, mode, create);
    await new Promise<void>((resolve, reject) => {
      relay.server.once("error", reject);
      relay.server.listen(socket, () => resolve());
    });
    chmodSync(socket, 0o600);
    return relay;
  }

  /** Shows a tab to Patchright (`chosen`): Chrome attaches it, Patchright is told. */
  async show(targetId: string): Promise<void> {
    this.expected.add(targetId);
    try {
      await this.chrome.send("Target.attachToTarget", { targetId, flatten: true });
    } catch (error) {
      this.expected.delete(targetId);
      throw error;
    }
  }

  /** Takes a tab back from Patchright: detached, Patchright is told. */
  async hide(targetId: string): Promise<void> {
    const sessions = [...this.sessions].filter(([, target]) => target === targetId).map(([sessionId]) => sessionId);
    // a tab closed meanwhile has no session to detach: its refusal says nothing
    await Promise.all(sessions.map((sessionId) => this.chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined)));
  }

  /**
   * What Patchright still waits for on a tab shown to it: its sessions of the tab, whether the tab's
   * attachment is still to come, and its commands on those sessions not answered yet (their methods).
   */
  waiting(targetId: string): { sessions: number; expected: boolean; unanswered: string[] } {
    const sessions = new Set([...this.sessions].filter(([, target]) => target === targetId).map(([sessionId]) => sessionId));
    const unanswered = [...this.pending.values()].filter((command) => command.sessionId !== undefined && sessions.has(command.sessionId)).map((command) => command.method);
    return { sessions: sessions.size, expected: this.expected.has(targetId), unanswered };
  }

  /** Stops listening; what Patchright attached is detached. The number of sessions detached. */
  async close(): Promise<number> {
    this.client?.close();
    await this.closed;
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.socket, { force: true });
    const sessions = [...this.sessions.keys()];
    this.sessions.clear();
    if (this.chrome.alive) {
      await this.chrome.send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => undefined);
      await Promise.all(sessions.map((sessionId) => this.chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined)));
    } else {
      // the browser ended: nothing is attached to it any more
    }
    return sessions.length;
  }

  private accept(client: WebSocket): void {
    if (this.client !== undefined) {
      client.close(1008, "one connection at a time");
    } else {
      this.client = client;
      let done: () => void = () => undefined;
      this.closed = new Promise((resolve) => (done = resolve));
      this.link = this.chrome.connect((message, raw) => {
        if (this.forChrome(message)) {
          client.send(raw);
        } else {
          // the host's, or a tab Patchright is not shown
        }
      });
      client.on("message", (data) => void this.fromPatchright(client, data.toString()));
      client.on("close", () => {
        this.link?.end();
        this.link = undefined;
        done();
      });
      this.chrome.onExit(() => client.close());
    }
  }

  /** A message of Patchright: passed on, or answered here (`chosen`: auto-attaching, a tab it makes). */
  private async fromPatchright(client: WebSocket, raw: string): Promise<void> {
    const message = JSON.parse(raw) as Message;
    const browserLevel = message.sessionId === undefined;
    if (message.method === "Browser.close") {
      if (this.mode === "all") {
        // closed as the operator's Cmd+Q closes it: the call goes on once it ended (the connection with it)
        await this.chrome.close();
      } else {
        client.send(JSON.stringify({ id: message.id, error: { code: -32000, message: "the operator's browser is closed by the operator" } }));
      }
    } else if (this.mode === "chosen" && browserLevel && message.method === "Target.setAutoAttach") {
      // Patchright sees the tabs the host shows it
      client.send(JSON.stringify({ id: message.id, result: {} }));
    } else if (this.mode === "chosen" && browserLevel && message.method === "Target.createTarget") {
      try {
        const targetId = await this.create(message.params ?? {});
        client.send(JSON.stringify({ id: message.id, result: { targetId } }));
      } catch (error) {
        client.send(JSON.stringify({ id: message.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }));
      }
    } else {
      if (message.method === "Target.attachToTarget" && typeof message.params?.targetId === "string") {
        // a session Patchright asks for itself (a page's CDP session): its attachment is its own
        this.expected.add(message.params.targetId);
      } else {
        // another command
      }
      if (message.id !== undefined) {
        this.pending.set(message.id, { method: message.method ?? "", ...(message.sessionId !== undefined ? { sessionId: message.sessionId } : {}) });
      } else {
        // no answer expected
      }
      this.link?.write(raw);
    }
  }

  /** Whether a message of Chrome is Patchright's; its sessions noted on the way. */
  private forChrome(message: Message): boolean {
    const params = message.params ?? {};
    const targetId = (params.targetInfo as { targetId?: string } | undefined)?.targetId;
    if (message.id !== undefined) {
      return this.pending.delete(message.id);
    } else if (message.method === "Target.attachedToTarget" && typeof params.sessionId === "string" && targetId !== undefined) {
      // a tab shown to it, one it asked for, or a frame of a page of its
      const its = this.mode === "all" || (message.sessionId !== undefined ? this.sessions.has(message.sessionId) : this.expected.delete(targetId));
      if (its) {
        this.sessions.set(params.sessionId, targetId);
      } else {
        // the host's own session
      }
      return its;
    } else if (message.method === "Target.detachedFromTarget" && typeof params.sessionId === "string") {
      return this.sessions.delete(params.sessionId);
    } else if (message.sessionId !== undefined) {
      return this.sessions.has(message.sessionId);
    } else {
      // an event of the browser's session (tabs found, a download): Patchright reads what it needs
      return true;
    }
  }
}
