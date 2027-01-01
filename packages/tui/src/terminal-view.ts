// A terminal in a frame `╭─╮`, one component for the session's terminal over the main area (plan
// polish-3 F) and a task in a terminal in the main area (extension/src/tasks/tty.ts), drawn from the
// client's terminal model, the terminal's own cursor where the program's stands.
//
// The session's terminal: in the accent border colour, its title naming the directory and the key
// that hides it; while it is shown every key goes to the shell (Tab, Ctrl+C, Esc too) but the one
// that hides it. When the shell exited, Enter starts another.
//
// A task's: its size is its own (the model's), cut to the room the view has (the rows around the
// cursor); its title names the task, its size and the key that takes it over. Taken over (the key, or
// a click) the frame is in the accent colour and every key and click is the program's but the one
// that gives it back.
//
// A key, whatever form this terminal reports it in (legacy bytes, the kitty protocol, a repeat),
// becomes one key, and the key the bytes the program inside asked for (terminal/src/keys.ts);
// releases are dropped, pasted text is bracketed only where the program asked. The wheel scrolls
// the history unless the program asked for the mouse (then it is the program's, as a task's clicks,
// in the encoding it asked for: terminal/src/mouse.ts); Shift+PgUp/PgDn always do.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, decodeKittyPrintable, isKeyRelease, matchesKey, parseKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { TerminalModel } from "#client/model/terminal-model.ts";
import { encodeKey, keyFromId, type KeyModes } from "#terminal/keys.ts";
import type { MouseAction, MouseButton } from "#terminal/mouse.ts";

const PASTE = /^\x1b\[200~([\s\S]*)\x1b\[201~$/;

/** What this terminal reported, as the program inside reads it; "" for nothing it reads. */
export function shellBytes(data: string, modes: KeyModes & { bracketedPaste: boolean }): string {
  const pasted = PASTE.exec(data);
  const printable = decodeKittyPrintable(data);
  const id = parseKey(data);
  if (pasted !== null) {
    return modes.bracketedPaste ? data : (pasted[1] ?? "");
  } else if (isKeyRelease(data)) {
    return ""; // only presses (and repeats) type
  } else if (printable !== undefined) {
    return printable;
  } else if (/^[^\x00-\x1f\x7f]+$/.test(data)) {
    return data; // text as it came: characters are themselves
  } else if (id !== undefined) {
    return encodeKey(keyFromId(id), modes) ?? "";
  } else if (!data.startsWith("\x1b")) {
    return data; // text as it came (several characters, a character pi-tui has no name for)
  } else {
    return ""; // a sequence no key: nothing the program reads
  }
}

/** A task's terminal: its name in the title, whether the operator took it over, how they take it. */
export type TaskTerminal = { title: string; captured: () => boolean; take: () => void };

export class TerminalView implements Component, Focusable {
  private readonly model: TerminalModel;
  private readonly theme: () => Theme;
  private readonly height: () => number;
  private readonly toggleKey: () => string;
  private readonly task: TaskTerminal | undefined;
  /** The row of the screen the view's first row shows (a task cut to the room it has). */
  private top = 0;
  focused = false;

  constructor(model: TerminalModel, theme: () => Theme, height: () => number, toggleKey: () => string, task?: TaskTerminal) {
    this.model = model;
    this.theme = theme;
    this.height = height;
    this.toggleKey = toggleKey;
    this.task = task;
  }

  get terminal(): TerminalModel {
    return this.model;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    const model = this.model;
    if (model.state === "exited" && this.task === undefined && matchesKey(data, "enter")) {
      void model.open(model.cols, model.rows);
    } else if (matchesKey(data, "shift+pageUp") || matchesKey(data, "shift+pageDown")) {
      model.scroll(matchesKey(data, "shift+pageUp") ? model.rows - 1 : -(model.rows - 1));
    } else if (model.state !== "exited") {
      // while the shell starts its keys wait in the model, in order
      const bytes = shellBytes(data, { ...model.keyModes, bracketedPaste: model.bracketedPaste });
      if (bytes !== "") {
        model.input(bytes);
      } else {
        // nothing the shell reads
      }
    } else {
      // exited: only Enter (above) starts another shell; a task's program is gone
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const model = this.model;
    const up = (event.wheelDelta ?? 0) < 0;
    // the cell under the pointer inside the frame (its border the first row and column), from 1
    const at = { col: Math.max(1, event.x), row: Math.max(1, event.y + this.top) };
    const mods = { shift: event.shift, alt: event.alt, ctrl: event.ctrl };
    if (this.task !== undefined && !this.task.captured()) {
      if (event.type === "wheel") {
        return { handled: true, render: model.scroll(up ? 3 : -3) };
      } else if (event.type === "press" || event.type === "click") {
        this.task.take(); // a click takes it over; the program does not get it
        return { handled: true };
      } else {
        return { handled: true };
      }
    } else if (event.type === "wheel" && !model.mouse) {
      return { handled: true, render: model.scroll(up ? 3 : -3) };
    } else if (event.type === "wheel") {
      this.pointer({ kind: "scroll", ...at, direction: up ? "up" : "down", mods });
      return { handled: true };
    } else if (this.task !== undefined && model.mouse && (event.type === "press" || event.type === "release" || event.type === "drag" || event.type === "move")) {
      // a task's program reads the pointer it asked for
      const button: MouseButton | undefined = event.button === "left" || event.button === "middle" || event.button === "right" ? event.button : undefined;
      const kind = event.type === "press" ? "down" : event.type === "release" ? "up" : "move";
      this.pointer({ kind, ...at, ...(button !== undefined ? { button } : {}), mods } as MouseAction);
      return { handled: true, ...(event.type === "press" ? { capture: true } : {}) };
    } else {
      return { handled: true };
    }
  }

  /** The pointer to the program, in the encoding it asked for; what its mode does not report is nothing. */
  private pointer(action: MouseAction): void {
    this.model.pointer(action);
  }

  render(width: number): string[] {
    const theme = this.theme();
    const model = this.model;
    const height = Math.max(4, this.height());
    const inner = Math.max(2, width - 2);
    const rows = height - 2;
    if (model.state === "closed") {
      void model.open(inner, rows);
    } else {
      model.resize(inner, rows);
    }

    const task = this.task;
    const captured = task?.captured() === true;
    const color = task !== undefined && !captured ? "border" : "borderAccent";
    const border = (text: string): string => theme.fg(color, text);
    const title =
      task !== undefined
        ? ` ${task.title} · ${model.cols}×${model.rows} · ${this.toggleKey()} ${captured ? "gives it back" : "takes it over"} `
        : model.program.kind === "prompt"
          ? " message · the editor's exit puts it back "
          : ` terminal · ${model.cwd} · ${this.toggleKey()} hide `;
    const shown = truncateToWidth(title, Math.max(0, inner - 2), "...");
    const top = border(`╭─${shown}${"─".repeat(Math.max(0, inner - 1 - visibleWidth(shown)))}╮`);
    const bottom = border(`╰${"─".repeat(inner)}╯`);

    const view = model.view(this.focused && model.state === "open" ? CURSOR_MARKER : undefined, task !== undefined ? rows : undefined);
    this.top = view.top;
    const body = Array.from({ length: rows }, (_, row) => view.lines[row] ?? "");
    if (model.state === "exited") {
      body[rows - 1] = theme.fg("warning", task !== undefined ? `[exited ${model.exitCode ?? "?"}]` : `[exited ${model.exitCode ?? "?"}] · enter restarts · ${this.toggleKey()} hides`);
    } else if (model.state === "opening") {
      body[0] = theme.fg("dim", "starting...");
    } else {
      // the program's screen
    }
    const side = border("│");
    return [top, ...body.map((line) => `${side}${truncateToWidth(line, inner, "", true)}\x1b[0m${side}`), bottom];
  }
}
