// The component bridge: an extension's pi-tui component (ctx.ui.custom) runs here, in the agent,
// and terminal clients show it. Each requested render goes out as ANSI lines at the width the
// clients reported; their keys come back as terminal input; `done` closes it on every client.
// Component widgets are drawn the same way into widget lines. The clients' pointer comes back as
// mouse events at a cell, their height as the terminal's rows. A component has one terminal: its
// size is that of the client the operator acted in last (its owner); the other clients show the same
// lines, and a size they tell is kept for when one of them becomes the owner. Without a client that can draw
// components (none attached in full with the capability), custom() waits for one and says so in the
// status line.

import { getKeybindings, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { BridgedComponent, ComponentMouse, HapEvent } from "#protocol/hap.ts";
import { libraryKeybindings } from "#client/input/library-keys.ts";
import { installKeybindings } from "#extension/presentation/tui/keybindings.ts";

/** What a factory receives as `tui`: render requests and the terminal's size. */
type BridgeTui = { requestRender(force?: boolean): void; terminal: { columns: number; rows: number } };

type Open = { id: string; component: Component; overlay: boolean; lines: string[]; scheduled: boolean };

type Size = { width: number; rows: number };

type Factory<T> = (tui: BridgeTui, theme: Theme, keybindings: unknown, done: (result: T) => void) => Component | Promise<Component>;

const DEFAULT_WIDTH = 100;
const DEFAULT_ROWS = 40;
/** The status line's key while a component waits for a client that can show it. */
const WAITING_STATUS = "harness-component";

export class ComponentBridge {
  private readonly emit: (event: HapEvent) => void;
  private readonly theme: () => Theme;
  private readonly open = new Map<string, Open>();
  private counter = 0;
  private width = DEFAULT_WIDTH;
  private rows = DEFAULT_ROWS;
  /** Clients that can draw components (the hub's harness_clients), by connection. */
  private clients: string[] = [];
  /** The size each client told last, the latest told last in order. */
  private readonly sizes = new Map<string, Size>();
  /** The client the operator acted in last: its size is the terminal's. */
  private owner: string | undefined;
  /** Components waiting for such a client. */
  private readonly waiting: (() => void)[] = [];

  constructor(emit: (event: HapEvent) => void, theme: () => Theme) {
    this.emit = emit;
    this.theme = theme;
    // a component and the hints of pi's components read the process's keybindings (pi-tui's
    // getKeybindings, passed to every factory): harness's, with the default keys every window has
    installKeybindings(libraryKeybindings());
  }

  /**
   * The attached clients that can show components now; components waiting for one open when one
   * comes. An owner gone leaves the size to the client that told its size last.
   */
  setClients(clients: string[]): void {
    this.clients = clients;
    for (const client of [...this.sizes.keys()]) {
      if (!clients.includes(client)) {
        this.sizes.delete(client);
      } else {
        // still attached
      }
    }
    if (this.owner !== undefined && !clients.includes(this.owner)) {
      this.owner = [...this.sizes.keys()].at(-1);
      this.applyOwnerSize();
    } else {
      // the owner stays, or there is none yet
    }
    if (clients.length > 0 && this.waiting.length > 0) {
      this.emit({ type: "harness_ui", method: "status", key: WAITING_STATUS });
      for (const open of this.waiting.splice(0)) {
        open();
      }
    } else {
      // nobody waits, or still no client
    }
  }

  private tui(render: () => void): BridgeTui {
    const bridge = this;
    return {
      requestRender: render,
      terminal: {
        get columns() {
          return bridge.width;
        },
        get rows() {
          return bridge.rows;
        },
      },
    };
  }

  /** ctx.ui.custom: the component's result once a client that can show it answers it. */
  async custom<T>(factory: Factory<T>, options?: { overlay?: boolean }): Promise<T | undefined> {
    if (this.clients.length === 0) {
      this.emit({ type: "harness_ui", method: "status", key: WAITING_STATUS, text: "an extension's dialog waits for a client that can show it (harness, the app)" });
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      // a client shows it now
    }
    {
      this.counter += 1;
      const id = `c${this.counter}`;
      return await new Promise<T | undefined>((resolve, reject) => {
        let entry: Open | undefined;
        const render = (): void => this.schedule(id);
        const done = (result: T): void => {
          this.close(id);
          resolve(result);
        };
        Promise.resolve(factory(this.tui(render), this.theme(), getKeybindings(), done))
          .then((component) => {
            entry = { id, component, overlay: options?.overlay === true, lines: [], scheduled: false };
            this.open.set(id, entry);
            this.emit({ type: "harness_component_open", componentId: id, overlay: entry.overlay });
            this.draw(entry);
          })
          .catch(reject);
      });
    }
  }

  /** A component widget: drawn into lines at the clients' width on every render request. */
  widget(factory: (tui: BridgeTui, theme: Theme) => Component, send: (lines: string[]) => void): () => void {
    let component: Component | undefined;
    let disposed = false;
    const draw = (): void => {
      if (component !== undefined && !disposed) {
        send([...component.render(this.width)]);
      } else {
        // not built yet, or removed
      }
    };
    component = factory(this.tui(() => queueMicrotask(draw)), this.theme());
    draw();
    return () => {
      disposed = true;
      (component as { dispose?: () => void } | undefined)?.dispose?.();
    };
  }

  private schedule(id: string): void {
    const entry = this.open.get(id);
    if (entry !== undefined && !entry.scheduled) {
      entry.scheduled = true;
      queueMicrotask(() => {
        entry.scheduled = false;
        this.draw(entry);
      });
    } else {
      // closed, or a render is pending
    }
  }

  private draw(entry: Open): void {
    if (this.open.get(entry.id) === entry) {
      entry.lines = [...entry.component.render(this.width)];
      this.emit({ type: "harness_component_render", componentId: entry.id, lines: entry.lines });
    } else {
      // closed meanwhile
    }
  }

  private close(id: string): void {
    const entry = this.open.get(id);
    if (entry !== undefined) {
      this.open.delete(id);
      (entry.component as { dispose?: () => void }).dispose?.();
      this.emit({ type: "harness_component_close", componentId: id });
    } else {
      // closed already
    }
  }

  input(componentId: string, data: string): void {
    const entry = this.open.get(componentId);
    if (entry === undefined) {
      throw new Error(`no component ${componentId}`);
    } else {
      entry.component.handleInput?.(data);
      this.schedule(componentId);
    }
  }

  /** The pointer at a cell of a component: its handleMouse gets it as pi-tui's TUI would give it. */
  mouse(componentId: string, event: ComponentMouse): void {
    const entry = this.open.get(componentId);
    if (entry === undefined) {
      throw new Error(`no component ${componentId}`);
    } else {
      const handler = (entry.component as { handleMouse?: (event: TuiMouseEvent) => unknown }).handleMouse;
      handler?.call(entry.component, {
        type: event.type,
        button: event.button,
        x: event.x,
        y: event.y,
        screenX: event.x,
        screenY: event.y,
        width: this.width,
        height: entry.lines.length,
        shift: false,
        alt: false,
        ctrl: false,
        ...(event.wheelDelta !== undefined ? { wheelDelta: event.wheelDelta } : {}),
        ...(event.type === "click" ? { clickCount: 1 } : {}),
      });
      this.schedule(componentId);
    }
  }

  /** The operator acted in a client (a message, keys, a click, an answer): its size becomes the terminal's. */
  active(client: string): void {
    if (!this.clients.includes(client)) {
      return; // a client that draws no components (an agent giving its subagent work, a client in summary)
    } else if (client !== this.owner) {
      this.owner = client;
      this.applyOwnerSize();
    } else {
      // the owner already
    }
  }

  /** A client's size: the terminal's when it is the owner's (a client telling one with no owner yet becomes it). */
  resize(componentId: string, width: number, rows: number | undefined, client: string | undefined): void {
    if (!this.open.has(componentId)) {
      return; // closed meanwhile
    } else if (client === undefined) {
      // a client of no connection (this agent's own tests): the terminal's size as told
      this.apply({ width, rows: rows ?? this.rows });
    } else {
      this.sizes.delete(client);
      this.sizes.set(client, { width, rows: rows ?? this.sizes.get(client)?.rows ?? this.rows });
      this.owner ??= client;
      if (client === this.owner) {
        this.applyOwnerSize();
      } else {
        // another client's: kept for when it becomes the owner
      }
    }
  }

  private applyOwnerSize(): void {
    const size = this.owner !== undefined ? this.sizes.get(this.owner) : undefined;
    if (size !== undefined) {
      this.apply(size);
    } else {
      // the owner told no size yet: the terminal keeps its own
    }
  }

  /** The terminal's size; every open component drawn again at it when it changed. */
  private apply(size: Size): void {
    if (size.width !== this.width || size.rows !== this.rows) {
      this.width = size.width;
      this.rows = size.rows;
      for (const entry of this.open.values()) {
        entry.component.invalidate();
        this.schedule(entry.id);
      }
    } else {
      // the same size
    }
  }

  snapshot(): BridgedComponent[] {
    return [...this.open.values()].map((entry) => ({ componentId: entry.id, overlay: entry.overlay, lines: entry.lines }));
  }
}
