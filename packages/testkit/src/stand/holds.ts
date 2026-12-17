// Requests a test holds on their way to the hub: a client's requests of an operation wait until the
// test lets them go, in the order they were sent, the hub answering each then as it would have. A
// write on its way for as long as a step needs it — the window between a client's change and its
// hub's answer, made to last instead of hoped for (two clients writing at once, a tab switched while
// a write travels).

import type { ClientFrame, HubFrame, HubOp, Transport } from "#protocol/hub.ts";

type Held = { client: string; op: HubOp; send: () => void };

export class Holds {
  private readonly rules = new Set<string>();
  private readonly held: Held[] = [];
  private readonly listeners = new Set<() => void>();

  /** `client`'s requests of `op` wait from now on (until `release`). */
  hold(client: string, op: HubOp): void {
    this.rules.add(`${client}\u0000${op}`);
  }

  /** How many of `client`'s requests of `op` wait now. */
  waiting(client: string, op: HubOp): number {
    return this.held.filter((each) => each.client === client && each.op === op).length;
  }

  /** `client`'s requests of `op` go no longer held: those waiting go now, in their order. */
  release(client: string, op: HubOp): void {
    this.rules.delete(`${client}\u0000${op}`);
    const going = this.held.filter((each) => each.client === client && each.op === op);
    for (const each of going) {
      this.held.splice(this.held.indexOf(each), 1);
      each.send();
    }
  }

  /** Hears a request held (a test waits for it to be held, never for a time). */
  onHeld(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `client`'s transport, its requests held by the rules. */
  wrap(client: string, transport: Transport): Transport {
    return {
      send: (frame: ClientFrame) => {
        if (frame.k === "req" && this.rules.has(`${client}\u0000${frame.op}`)) {
          this.held.push({ client, op: frame.op, send: () => transport.send(frame) });
          for (const listener of this.listeners) {
            listener();
          }
        } else {
          transport.send(frame);
        }
      },
      onFrame: (listener: (frame: HubFrame) => void) => transport.onFrame(listener),
      onClose: (listener: (reason: string) => void) => transport.onClose(listener),
      close: () => transport.close(),
    };
  }
}
