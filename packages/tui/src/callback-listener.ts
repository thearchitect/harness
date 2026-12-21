// Listens on this machine for the ways back the window passes on to sign-ins on other machines'
// hubs (client/workbench/callback-relays.ts): one HTTP listener per way back, on its loopback port;
// each browser request goes to the workbench, which passes it to the hub, and the hub's answer —
// the sign-in's listener's own — goes back to the browser.

import { createServer, type Server } from "node:http";
import type { CallbackRelay } from "#client/workbench/callback-relays.ts";
import type { CallbackResponse } from "#protocol/callback.ts";

export type CallbackListenerHost = {
  relay(key: string, target: string): Promise<CallbackResponse>;
  busy(key: string): void;
  /**
   * The port to listen on for a way back's port: the same one — the browser comes back there. A test,
   * whose "other machine" is this one, listens on any free port and sends its browser there.
   */
  port?: (port: number) => number;
};

const failurePage = (message: string): string => `<!doctype html><meta charset=utf-8><title>harness</title><p>The sign-in could not be passed on: ${message.replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"))}</p>`;

export class CallbackListener {
  private readonly host: CallbackListenerHost;
  /** The listener of each way back, by its key; `listening` settles once it listens or found its port busy. */
  private readonly servers = new Map<string, { server: Server; port: number; listening: Promise<void> }>();

  constructor(host: CallbackListenerHost) {
    this.host = host;
  }

  /** Listens for the ways back there are now; those that ended stop. */
  follow(relays: readonly CallbackRelay[]): void {
    const keys = new Set(relays.map((relay) => relay.key));
    for (const [key, open] of this.servers) {
      if (!keys.has(key)) {
        open.server.close();
        this.servers.delete(key);
      } else {
        // still open
      }
    }
    for (const relay of relays) {
      if (this.servers.has(relay.key)) {
        continue; // listening already
      } else {
        this.servers.set(relay.key, this.listen(relay));
      }
    }
  }

  /** Once every way back followed listens or found its port busy: the port each listens on, by its way back's (for tests). */
  async ready(): Promise<Map<number, number>> {
    await Promise.all([...this.servers.values()].map((open) => open.listening));
    const ports = new Map<number, number>();
    for (const open of this.servers.values()) {
      const address = open.server.address();
      if (address !== null && typeof address === "object") {
        ports.set(open.port, address.port);
      } else {
        // its port was busy: it does not listen
      }
    }
    return ports;
  }

  stop(): void {
    for (const open of this.servers.values()) {
      open.server.close();
    }
    this.servers.clear();
  }

  private listen(relay: CallbackRelay): { server: Server; port: number; listening: Promise<void> } {
    const server = createServer((incoming, response) => {
      if (incoming.method !== "GET") {
        response.writeHead(405).end();
        return;
      } else {
        this.host.relay(relay.key, incoming.url ?? "/").then(
          (answer) => {
            response.writeHead(answer.status, answer.headers);
            response.end(Buffer.from(answer.body, "base64"));
          },
          (error: unknown) => {
            response.writeHead(502, { "content-type": "text/html; charset=utf-8" });
            response.end(failurePage(error instanceof Error ? error.message : String(error)));
          },
        );
      }
    });
    const listening = new Promise<void>((resolve) => {
      server.once("listening", () => resolve());
      server.on("error", () => {
        this.host.busy(relay.key);
        resolve();
      });
    });
    server.listen(this.host.port?.(relay.port) ?? relay.port, relay.host === "localhost" ? "127.0.0.1" : relay.host);
    return { server, port: relay.port, listening };
  }
}
