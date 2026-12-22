// What the hub tells its clients of itself (HubStatus: the /hub dialog, the panel), in one place. Its
// parts belong to who makes them (the network, the devices, the providers' proxy, keep awake, the
// update); each reaches the clients one way only: `set`. It compares the part with the one told
// before, numbers the new status and publishes it — so a part cannot change without every client
// hearing of it, and hub_status answers exactly what was published last.

import type { HubStatus } from "#protocol/hub.ts";

export type HubParts = Omit<HubStatus, "seq">;

export class HubState {
  private status: HubStatus;
  private readonly publish: (status: HubStatus) => void;

  constructor(initial: HubParts, publish: (status: HubStatus) => void) {
    this.status = { ...initial, seq: 1 };
    this.publish = publish;
  }

  /** The status as it was published last: a new object at each change, never changed in place. */
  current(): HubStatus {
    return this.status;
  }

  /** A part as it is now (undefined: there is none of it): told to every client when it differs. */
  set<K extends keyof HubParts>(part: K, value: HubParts[K]): void {
    if (JSON.stringify(value) === JSON.stringify(this.status[part])) {
      return; // as told already
    } else {
      this.status = { ...this.status, [part]: value, seq: (this.status.seq ?? 0) + 1 };
      this.publish(this.status);
    }
  }
}
