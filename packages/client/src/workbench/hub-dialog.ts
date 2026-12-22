// A hub's paired devices in the editor's place, the same model in every UI (the panel's DEVICES opens
// it: a QR code and a link need more room than the panel has): a device — its name, revoking it —
// and adding one — a name, then a one-time code with its link and QR code, and whether it was used or
// expired. ↑/↓ choose a row, Enter acts on it, ← goes back (to the panel from the first screen), Esc
// closes. Rows that take text are fields: typing goes into them, Enter applies. The hub's status is
// the client's copy, read at each use: the dialog keeps none, and an operation's answer reaches it
// the way the hub's events do.

import type { HubStatus } from "#protocol/hub.ts";

/** A pairing made here: its code, its link (when the hub knows its address) and its QR code. */
export type DialogPairing = { id: string; code: string; expires: number; link?: string; qr?: { size: number; modules: string } };

export type HubDialogRow = { kind: "field"; id: "rename" | "name"; label: string; value: string } | { kind: "action"; id: "copy" | "again" | "revoke"; label: string };

export type HubDialogScreen = { kind: "device"; name: string } | { kind: "add" } | { kind: "pairing"; pairing: DialogPairing };

export type HubDialogDeps = {
  /** The hub's status as the client knows it now. */
  status(): Readonly<HubStatus> | undefined;
  pair(name: string | undefined): Promise<DialogPairing>;
  rename(name: string, to: string): Promise<void>;
  revoke(name: string): Promise<void>;
  copy(text: string): void;
  now(): number;
  changed(): void;
  notify(message: string): void;
  close(): void;
  /** Back to the panel, on the device's row, or on `+ add device`. */
  panel(device: string | undefined): void;
};

function clock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export class HubDialog {
  readonly hub: string;
  private readonly deps: HubDialogDeps;
  screen: HubDialogScreen;
  selected = 0;
  /** What the selected field holds while it is typed (applied with Enter). */
  draft: string | undefined;
  error: string | undefined;

  constructor(hub: string, screen: HubDialogScreen, deps: HubDialogDeps) {
    this.hub = hub;
    this.screen = screen;
    this.deps = deps;
  }

  title(): string {
    return this.screen.kind === "device" ? `device ${this.screen.name}` : "add device";
  }

  hint(): string {
    return "↑↓ select · enter apply · ← back · esc close";
  }

  rows(): HubDialogRow[] {
    const screen = this.screen;
    switch (screen.kind) {
      case "device":
        return [
          { kind: "field", id: "rename", label: "name", value: screen.name },
          { kind: "action", id: "revoke", label: "revoke: it is disconnected and cannot come back without pairing again" },
        ];
      case "add":
        return [{ kind: "field", id: "name", label: "name (empty: the device's own)", value: "" }];
      case "pairing":
        return [...(screen.pairing.link !== undefined ? [{ kind: "action" as const, id: "copy" as const, label: "copy link" }] : []), { kind: "action", id: "again", label: "new code" }];
      default:
        throw new Error(`unknown screen: ${JSON.stringify(screen satisfies never)}`);
    }
  }

  /** The state of the code shown: open until when, used by whom, or expired. */
  pairingState(): { kind: "open"; until: string } | { kind: "used"; device: string } | { kind: "expired" } | undefined {
    const screen = this.screen;
    if (screen.kind !== "pairing") {
      return undefined;
    } else {
      const known = this.deps.status()?.pairings.find((pairing) => pairing.id === screen.pairing.id);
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
    this.selected = (this.selected + delta + count) % count;
    this.draft = undefined;
    this.deps.changed();
  }

  /** Typing on a field row: what it holds now. */
  type(text: string): void {
    if (this.rows()[this.selected]?.kind === "field") {
      this.draft = text;
      this.deps.changed();
    } else {
      // not a field: typing does nothing here
    }
  }

  async enter(): Promise<void> {
    const row = this.rows()[this.selected];
    const screen = this.screen;
    const value = (this.draft ?? (row?.kind === "field" ? row.value : "")).trim();
    this.draft = undefined;
    switch (row?.id) {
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
      case "revoke":
        if (screen.kind === "device") {
          await this.run(async () => {
            await this.deps.revoke(screen.name);
            this.deps.panel(undefined);
          });
        } else {
          // the device's screen alone has it
        }
        break;
      case "name":
        await this.pair(value !== "" ? value : undefined);
        break;
      case "again":
        await this.pair(undefined);
        break;
      case "copy":
        if (screen.kind === "pairing" && screen.pairing.link !== undefined) {
          this.deps.copy(screen.pairing.link);
          this.deps.notify("the link is copied");
        } else {
          // the row is there with a link alone
        }
        break;
      case undefined:
        break; // no row
      default:
        throw new Error(`unknown row: ${JSON.stringify(row satisfies never)}`);
    }
  }

  private async pair(name: string | undefined): Promise<void> {
    await this.run(async () => {
      const pairing = await this.deps.pair(name);
      this.go({ kind: "pairing", pairing });
    });
  }

  /** ←: the screen before; the panel from the first one. */
  back(): void {
    switch (this.screen.kind) {
      case "device":
        this.deps.panel(this.screen.name);
        break;
      case "add":
        this.deps.panel(undefined);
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
