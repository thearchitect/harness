// A terminal's screen as its owner tells it (protocol/tty.ts): the screen (screen.ts) and the numbered
// changes of it — what the program wrote, the size it was given, its exit — each told once the
// screen holds it, so a snapshot taken in between names the last change it includes and a copy
// applies exactly the ones after it (replica.ts). The snapshot is the screen serialized with its
// history, and the modes serializing leaves out (the kitty flags, the mouse encoding), so a copy's
// keys and clicks reach the program as it asked. The owners: the hub's session terminals
// (hub/src/terminals.ts), the agent's tasks in a terminal (extension/src/tasks/tty.ts), the tests'
// product window.

import serialize from "@xterm/addon-serialize";
import type { TtyChange, TtySnapshot } from "#protocol/tty.ts";
import { Screen } from "./screen.ts";

/** After the last input, the time the program writes nothing in that says it has drawn its answer (output_get `wait_until_settled`). */
export const SETTLED_MS = 300;

type Change = TtyChange extends infer C ? (C extends unknown ? Omit<C, "seq"> : never) : never;

export class ScreenStream {
  readonly screen: Screen;
  private readonly serializer: InstanceType<typeof serialize.SerializeAddon>;
  private readonly scrollback: number;
  private readonly listeners = new Set<(change: TtyChange) => void>();
  private last = 0;

  constructor(options: { cols: number; rows: number; scrollback: number }) {
    this.screen = new Screen(options);
    this.scrollback = options.scrollback;
    this.serializer = new serialize.SerializeAddon();
    this.screen.term.loadAddon(this.serializer as never);
  }

  /** The number of the last change told. */
  get seq(): number {
    return this.last;
  }

  /** Each change once the screen holds it, in order. */
  onChange(listener: (change: TtyChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** What the program wrote. */
  output(data: string): void {
    this.screen.write(data, () => this.tell({ kind: "output", data }));
  }

  /** The size it is given, in the order of what it wrote before; told when it is another. */
  resize(cols: number, rows: number): void {
    this.screen.write("", () => {
      const before = { cols: this.screen.cols, rows: this.screen.rows };
      this.screen.resize(cols, rows);
      if (this.screen.cols !== before.cols || this.screen.rows !== before.rows) {
        this.tell({ kind: "resize", cols: this.screen.cols, rows: this.screen.rows });
      } else {
        // that size already
      }
    });
  }

  /** Its program exited, after what it wrote. */
  exit(code: number, signal?: string): void {
    this.screen.write("", () => this.tell({ kind: "exit", code, ...(signal !== undefined ? { signal } : {}) }));
  }

  /** The screen as it is once everything written before is in it, and the last change it includes. */
  snapshot(): Promise<TtySnapshot> {
    return new Promise((resolve) => {
      this.screen.write("", () => {
        resolve({ screen: this.serializer.serialize({ scrollback: this.scrollback }) + this.screen.modesAnsi(), seq: this.last, cols: this.screen.cols, rows: this.screen.rows });
      });
    });
  }

  dispose(): void {
    this.listeners.clear();
    this.screen.dispose();
  }

  private tell(change: Change): void {
    this.last += 1;
    const numbered = { ...change, seq: this.last } as TtyChange;
    for (const listener of [...this.listeners]) {
      listener(numbered);
    }
  }
}
