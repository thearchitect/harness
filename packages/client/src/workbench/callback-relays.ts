// A browser's way back from a sign-in that runs on another machine's hub (protocol/callback.ts):
// a link this window opens sends the browser, when it is done, to a loopback port — of this
// machine, where nothing listens, since the sign-in waits on the hub's. While such a way back is
// open, a window that can listen (the TUI) listens on that port and passes each request on to the
// hub (callback_relay), where the sign-in's own listener answers it.
//
// One way back per port: a newer link on the port replaces it. It ends when the request on the
// path of its redirect_uri got its answer (a favicon's request passes on without ending it), when
// its port is busy on this machine, or when its hub goes.

import { type CallbackResponse, loopbackCallback } from "#protocol/callback.ts";

/** A way back being passed on: `key` names it for the UI; `hub` runs the sign-in. */
export type CallbackRelay = { key: string; hub: string; host: "127.0.0.1" | "localhost"; port: number; path: string };

export type CallbackRelaysHost = {
  /** Whether this window listens on this machine's ports (the TUI does; a browser or a phone cannot). */
  listens: boolean;
  /** This machine's hub, whose sign-ins need nothing passed on. */
  home(): string | undefined;
  connected(hub: string): boolean;
  request(hub: string, args: { host: "127.0.0.1" | "localhost"; port: number; target: string }): Promise<CallbackResponse>;
  notify(message: string): void;
  changed(): void;
  log(event: string, data: Record<string, unknown>): void;
};

export class CallbackRelays {
  private readonly host: CallbackRelaysHost;
  private readonly open = new Map<number, CallbackRelay>();
  private count = 0;

  constructor(host: CallbackRelaysHost) {
    this.host = host;
  }

  /** A link this window opens for a session of `hub`: a way back to pass on when it names a loopback port and the hub is elsewhere. */
  linkOpened(url: string, hub: string | undefined): void {
    const callback = loopbackCallback(url);
    if (!this.host.listens || callback === undefined || hub === undefined || hub === this.host.home()) {
      return; // nothing to pass on: no way back, or the hub's machine is this one (its listener is here)
    } else {
      this.count += 1;
      const relay: CallbackRelay = { key: String(this.count), hub, ...callback };
      this.open.set(callback.port, relay);
      this.host.log("callback_relay_open", { hub, port: callback.port, path: callback.path });
      this.host.changed();
    }
  }

  /** The ways back being passed on: those of hubs connected now. */
  list(): CallbackRelay[] {
    return [...this.open.values()].filter((relay) => this.host.connected(relay.hub));
  }

  /** A browser's request on a way back's port, passed on to its hub; the answer to its redirect path ends it. */
  async relay(key: string, target: string): Promise<CallbackResponse> {
    const relay = [...this.open.values()].find((candidate) => candidate.key === key);
    if (relay === undefined) {
      throw new Error("this sign-in's way back is over: start the sign-in again");
    } else {
      const answer = await this.host.request(relay.hub, { host: relay.host, port: relay.port, target });
      const path = target.split("?")[0];
      if (path === relay.path && this.open.get(relay.port) === relay) {
        this.open.delete(relay.port);
        this.host.log("callback_relay_done", { hub: relay.hub, port: relay.port, status: answer.status });
        this.host.changed();
      } else {
        // another request (a favicon), or a way back replaced meanwhile: it stays as it is
      }
      return answer;
    }
  }

  /** Its port is taken on this machine: the operator pastes the address the browser ends on. */
  busy(key: string): void {
    const relay = [...this.open.values()].find((candidate) => candidate.key === key);
    if (relay === undefined) {
      return; // over already
    } else {
      this.open.delete(relay.port);
      this.host.notify(`port ${relay.port} is busy on this machine: paste the address the browser ends on`);
      this.host.changed();
    }
  }
}
