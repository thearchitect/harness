// The /hub dialog, the same model in every UI: a hub's network access, the proxy its agents reach
// their model providers through (an address with credentials is set by `harness hub proxy on
// --stdin`, never typed on a screen), its paired devices, and
// adding a device (a name, then a one-time code with its link and QR code, and whether it was used
// or expired). ↑/↓ choose a row, Enter acts on it, ← goes back a screen, Esc closes. Rows that take
// text (the address, the link's address, a device's new name, the new device's name) are fields:
// typing goes into them, Enter applies. The hub's status is the client's copy, read at each use: the
// dialog keeps none, and an operation's answer reaches it the way the hub's events do.

import type { HubStatus } from "#protocol/hub.ts";
import { hasCredentials } from "#protocol/provider-gate.ts";

/** A pairing made here: its code, its link (when the hub knows its address) and its QR code. */
export type DialogPairing = { id: string; code: string; expires: number; link?: string; qr?: { size: number; modules: string } };

export type HubDialogRow =
  | { kind: "network"; label: string; on: boolean; locked: boolean }
  | { kind: "field"; id: "listen" | "url" | "proxyUrl" | "rename" | "name"; label: string; value: string; locked: boolean }
  | { kind: "toggle"; id: "proxy" | "providerProxy"; label: string; on: boolean; locked: boolean }
  | { kind: "device"; name: string; detail: string; connected: boolean }
  | { kind: "action"; id: "add" | "copy" | "again" | "revoke" | "keep"; label: string };

export type HubDialogScreen = { kind: "main" } | { kind: "device"; name: string } | { kind: "add" } | { kind: "pairing"; pairing: DialogPairing };

export type HubDialogDeps = {
  /** The hub's status as the client knows it now. */
  status(): Readonly<HubStatus> | undefined;
  /** Asks the hub for its status. */
  load(): Promise<void>;
  network(change: { enabled?: boolean; listen?: string; proxy?: boolean; url?: string }): Promise<void>;
  providerProxy(change: { enabled?: boolean; url?: string }): Promise<void>;
  pair(name: string | undefined): Promise<DialogPairing>;
  rename(name: string, to: string): Promise<void>;
  revoke(name: string): Promise<void>;
  copy(text: string): void;
  now(): number;
  changed(): void;
  notify(message: string): void;
  close(): void;
};

function since(now: number, at: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`;
}

function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** How an address with credentials is given: never typed on a screen nor an argument. */
export const PROXY_WITH_CREDENTIALS = "harness hub proxy on --stdin (the whole address from stdin)";

/** What a proxy's failure codes mean to the operator (provider-proxy.ts, themakers' PROTOCOL.md). */
const PROXY_PROBLEMS: Record<string, string> = {
  client_not_allowed: "the proxy refused the token",
  auth_failed: "the proxy refused the user and password",
  proxy_unreachable: "the proxy does not answer",
  proxy_refused: "the proxy refused the connection",
  proxy_invalid: "not a proxy harness knows",
  tunnel_unavailable: "the proxy does not answer",
  proxy_client_failed: "harness's own proxy client failed (the hub's log says why)",
  egress_unavailable: "the proxy's way out is down",
  connect_failed: "the proxy could not reach the provider",
};

/**
 * What the providers' proxy's on or off does not say: which way the connections go while it is off
 * (through the system's proxy, or straight), that it is on with no proxy given (so as when off),
 * why the proxy in use fails when it does, whether it has a token.
 */
export function providerProxyState(proxy: HubStatus["providerProxy"]): string {
  const asSystem = proxy.system !== undefined ? `through the system proxy ${proxy.system}` : "straight";
  const off = !proxy.enabled || proxy.url === undefined;
  const parts = [
    ...(proxy.enabled && proxy.url === undefined ? [`no proxy given: ${asSystem}`] : !proxy.enabled ? [asSystem] : []),
    ...(proxy.problem !== undefined && (!off || proxy.system !== undefined) ? [`failing: ${PROXY_PROBLEMS[proxy.problem.code] ?? proxy.problem.code}`] : []),
    ...(proxy.credentials ? ["credentials set"] : []),
  ];
  return parts.join(" · ");
}

export class HubDialog {
  readonly hub: string;
  private readonly deps: HubDialogDeps;
  screen: HubDialogScreen = { kind: "main" };
  /** The row chosen last: a row that went (a device revoked elsewhere) leaves the last one. */
  private chosen = 0;
  /** What the selected field holds while it is typed (applied with Enter). */
  draft: string | undefined;
  error: string | undefined;

  constructor(hub: string, deps: HubDialogDeps) {
    this.hub = hub;
    this.deps = deps;
    void this.refresh();
  }

  get status(): Readonly<HubStatus> | undefined {
    return this.deps.status();
  }

  get selected(): number {
    return Math.min(this.chosen, Math.max(0, this.rows().length - 1));
  }

  set selected(row: number) {
    this.chosen = row;
  }

  async refresh(): Promise<void> {
    await this.run(() => this.deps.load());
  }

  title(): string {
    switch (this.screen.kind) {
      case "main":
        return `hub ${this.hub}`;
      case "device":
        return `device ${this.screen.name}`;
      case "add":
      case "pairing":
        return "add device";
      default:
        throw new Error(`unknown screen: ${JSON.stringify(this.screen satisfies never)}`);
    }
  }

  hint(): string {
    return this.screen.kind === "main" ? "↑↓ select · enter apply · esc close" : "↑↓ select · enter apply · ← back · esc close";
  }

  rows(): HubDialogRow[] {
    const status = this.status;
    const screen = this.screen;
    if (status === undefined) {
      return [];
    } else {
      switch (screen.kind) {
        case "main": {
          const { network, providerProxy } = status;
          const locked = network.source === "service";
          const state = !network.enabled ? "off" : network.running ? "on" : `off: ${network.problem ?? "starting"}`;
          const proxyLocked = providerProxy.source === "service";
          const proxyState = providerProxyState(providerProxy);
          const now = this.deps.now();
          return [
            { kind: "network", label: `network ${state}${locked ? " (set by the service)" : ""}`, on: network.enabled, locked },
            { kind: "field", id: "listen", label: "listen", value: network.listen, locked },
            { kind: "toggle", id: "proxy", label: "behind a TLS proxy", on: network.proxy, locked },
            { kind: "field", id: "url", label: "address for links", value: network.url ?? "", locked },
            // a proxy the system sets: its address is the system's, on and off the operator's
            { kind: "toggle", id: "providerProxy", label: `providers through a proxy${proxyState !== "" ? ` (${proxyState})` : ""}`, on: providerProxy.enabled, locked: false },
            { kind: "field", id: "proxyUrl", label: `proxy${proxyLocked ? " (set by the system)" : ""}`, value: providerProxy.url ?? "", locked: proxyLocked },
            ...status.devices.map(
              (device): HubDialogRow => ({
                kind: "device",
                name: device.name,
                connected: device.connected,
                detail: device.connected ? `connected${device.address !== undefined ? ` from ${device.address}` : ""}` : device.lastSeen !== undefined ? `seen ${since(now, device.lastSeen)}${device.address !== undefined ? ` from ${device.address}` : ""}` : `paired ${since(now, device.created)}, never connected`,
              }),
            ),
            { kind: "action", id: "add", label: "+ add device" },
          ];
        }
        case "device":
          return [
            { kind: "field", id: "rename", label: "name", value: screen.name, locked: false },
            { kind: "action", id: "revoke", label: "revoke: it is disconnected and cannot come back without pairing again" },
          ];
        case "add":
          return [{ kind: "field", id: "name", label: "name (empty: the device's own)", value: "", locked: false }];
        case "pairing":
          return [
            ...(screen.pairing.link !== undefined ? [{ kind: "action" as const, id: "copy" as const, label: "copy link" }] : []),
            { kind: "action", id: "again", label: "new code" },
          ];
        default:
          throw new Error(`unknown screen: ${JSON.stringify(screen satisfies never)}`);
      }
    }
  }

  /** The state of the code shown: open until when, used by whom, or expired. */
  pairingState(): { kind: "open"; until: string } | { kind: "used"; device: string } | { kind: "expired" } | undefined {
    const screen = this.screen;
    if (screen.kind !== "pairing") {
      return undefined;
    } else {
      const known = this.status?.pairings.find((pairing) => pairing.id === screen.pairing.id);
      return known?.used !== undefined ? { kind: "used", device: known.used } : this.deps.now() >= screen.pairing.expires ? { kind: "expired" } : { kind: "open", until: clock(screen.pairing.expires) };
    }
  }

  /** The text a field shows: its draft while typed, else its value. */
  fieldText(row: HubDialogRow & { kind: "field" }): string {
    const selected = this.rows()[this.selected];
    return this.draft !== undefined && selected?.kind === "field" && selected.id === row.id ? this.draft : row.value;
  }

  move(delta: number): void {
    const count = this.rows().length;
    this.selected = count === 0 ? 0 : (this.selected + delta + count) % count;
    this.draft = undefined;
    this.deps.changed();
  }

  /** Typing on a field row: what it holds now. */
  type(text: string): void {
    const row = this.rows()[this.selected];
    if (row?.kind === "field" && !row.locked) {
      this.draft = text;
      this.deps.changed();
    } else {
      // not a field: typing does nothing here
    }
  }

  async enter(): Promise<void> {
    const row = this.rows()[this.selected];
    const screen = this.screen;
    if (row === undefined) {
      return; // nothing to act on yet
    } else {
      switch (row.kind) {
        case "network":
          await this.unlocked(row.locked, () => this.deps.network({ enabled: !row.on }));
          break;
        case "toggle":
          if (row.id === "proxy") {
            await this.unlocked(row.locked, () => this.deps.network({ proxy: !row.on }));
          } else {
            await this.unlockedProxy(row.locked, () => this.deps.providerProxy({ enabled: !row.on }));
          }
          break;
        case "field":
          await this.applyField(row);
          break;
        case "device":
          this.go({ kind: "device", name: row.name });
          break;
        case "action":
          if (row.id === "add") {
            this.go({ kind: "add" });
          } else if (row.id === "copy" && screen.kind === "pairing" && screen.pairing.link !== undefined) {
            this.deps.copy(screen.pairing.link);
            this.deps.notify("the link is copied");
          } else if (row.id === "again") {
            await this.pair(undefined);
          } else if (row.id === "revoke" && screen.kind === "device") {
            const name = screen.name;
            await this.run(async () => {
              await this.deps.revoke(name);
              this.go({ kind: "main" });
            });
          } else {
            // an action of another screen
          }
          break;
        default:
          throw new Error(`unknown row: ${JSON.stringify(row satisfies never)}`);
      }
    }
  }

  private async applyField(row: HubDialogRow & { kind: "field" }): Promise<void> {
    const value = (this.draft ?? row.value).trim();
    const screen = this.screen;
    this.draft = undefined;
    switch (row.id) {
      case "listen":
        await this.unlocked(row.locked, () => this.deps.network({ listen: value }));
        break;
      case "url":
        await this.unlocked(row.locked, () => this.deps.network({ url: value }));
        break;
      case "proxyUrl":
        // credentials are never typed on a screen: an address with them goes through stdin
        if (hasCredentials(value) || this.status?.providerProxy.credentials === true) {
          this.error = `an address with a password or token is changed by ${PROXY_WITH_CREDENTIALS}`;
        } else {
          await this.unlockedProxy(row.locked, () => this.deps.providerProxy({ url: value }));
        }
        break;
      case "rename":
        if (screen.kind === "device" && value !== "" && value !== screen.name) {
          await this.run(async () => {
            await this.deps.rename(screen.name, value);
            this.screen = { kind: "device", name: value };
          });
        } else {
          // unchanged
        }
        break;
      case "name":
        await this.pair(value !== "" ? value : undefined);
        break;
      default:
        throw new Error(`unknown field: ${JSON.stringify(row.id satisfies never)}`);
    }
  }

  private async pair(name: string | undefined): Promise<void> {
    await this.run(async () => {
      const pairing = await this.deps.pair(name);
      this.go({ kind: "pairing", pairing });
    });
  }

  private async unlocked(locked: boolean, change: () => Promise<void>): Promise<void> {
    if (locked) {
      this.deps.notify("the service's configuration sets the network access: change it there");
    } else {
      await this.run(change);
    }
  }

  private async unlockedProxy(locked: boolean, change: () => Promise<void>): Promise<void> {
    if (locked) {
      this.deps.notify("the system's configuration sets the providers' proxy's address: change it there");
    } else {
      await this.run(change);
    }
  }

  /** ←: the screen before; from the main screen nothing (Esc closes). */
  back(): void {
    switch (this.screen.kind) {
      case "main":
        break; // the first screen
      case "device":
      case "add":
        this.go({ kind: "main" });
        break;
      case "pairing":
        this.go({ kind: "add" });
        break;
      default:
        throw new Error(`unknown screen: ${JSON.stringify(this.screen satisfies never)}`);
    }
  }

  close(): void {
    this.deps.close();
  }

  private go(screen: HubDialogScreen): void {
    this.screen = screen;
    this.selected = 0;
    this.draft = undefined;
    this.deps.changed();
  }

  private async run(work: () => Promise<void>): Promise<void> {
    try {
      await work();
      this.error = undefined;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.deps.changed();
  }
}
