// The pointer as a terminal reports it to the program inside, by what the program asked for
// (screen.ts MouseModes): which events — presses only (X10), presses and releases and the wheel
// (normal), motion with a button held too (button), any motion (any) — and in which bytes — the
// default `CSI M` with coordinates as bytes, UTF-8 coordinates (1005), SGR (1006), urxvt (1015), as
// xterm writes them. One encoding for the operator's windows and the model's task_send alike.

import type { MouseModes } from "./screen.ts";

export type MouseButton = "left" | "middle" | "right";

export type MouseMods = { shift?: boolean; alt?: boolean; ctrl?: boolean };

/** One action of the pointer at a cell (`col`, `row` from 1); a click is a press and its release. */
export type MouseAction =
  | { kind: "click" | "down" | "up"; col: number; row: number; button?: MouseButton; mods?: MouseMods }
  | { kind: "move"; col: number; row: number; button?: MouseButton; mods?: MouseMods }
  | { kind: "scroll"; col: number; row: number; direction?: "up" | "down"; mods?: MouseMods };

const BUTTONS: Record<MouseButton, number> = { left: 0, middle: 1, right: 2 };

/** The default encoding's coordinates are bytes after 32: beyond 223 a terminal sends nothing. */
const BYTE_LIMIT = 223;

/** The UTF-8 encoding's coordinates are characters after 32, up to this. */
const UTF8_LIMIT = 2015;

/** What the program reads of one event: press, release or motion, its button's code with the modifiers. */
type Event = { code: number; release: boolean; col: number; row: number };

function modifiers(mods: MouseMods | undefined): number {
  return (mods?.shift === true ? 4 : 0) + (mods?.alt === true ? 8 : 0) + (mods?.ctrl === true ? 16 : 0);
}

function bytesOf(event: Event, modes: MouseModes): string | undefined {
  switch (modes.encoding) {
    case "sgr":
      return `\x1b[<${event.code};${event.col};${event.row}${event.release ? "m" : "M"}`;
    case "urxvt":
      return `\x1b[${(event.release ? 3 | (event.code & ~3) : event.code) + 32};${event.col};${event.row}M`;
    case "utf8":
      return event.col > UTF8_LIMIT || event.row > UTF8_LIMIT ? undefined : `\x1b[M${String.fromCharCode(32 + (event.release ? 3 | (event.code & ~3) : event.code), 32 + event.col, 32 + event.row)}`;
    case "default":
      return event.col > BYTE_LIMIT || event.row > BYTE_LIMIT ? undefined : `\x1b[M${String.fromCharCode(32 + (event.release ? 3 | (event.code & ~3) : event.code), 32 + event.col, 32 + event.row)}`;
    default:
      throw new Error(`unknown mouse encoding: ${JSON.stringify(modes.encoding satisfies never)}`);
  }
}

/** The events of an action the program's tracking reports, or why it reports none. */
function eventsOf(action: MouseAction, modes: MouseModes): Event[] | { refused: string } {
  const at = { col: Math.max(1, Math.floor(action.col)), row: Math.max(1, Math.floor(action.row)) };
  // X10 reports presses alone, without modifiers
  const mods = modes.tracking === "x10" ? 0 : modifiers(action.mods);
  switch (action.kind) {
    case "click":
    case "down":
    case "up": {
      const code = BUTTONS[action.button ?? "left"] + mods;
      const press = { code, release: false, ...at };
      const release = { code, release: true, ...at };
      if (modes.tracking === "none") {
        return { refused: "the program asked for no mouse reports: it reads keys only" };
      } else if (modes.tracking === "x10") {
        return action.kind === "up" ? { refused: "the program asked for presses only (X10): a release is not reported" } : [press];
      } else {
        return action.kind === "click" ? [press, release] : action.kind === "down" ? [press] : [release];
      }
    }
    case "move": {
      const button = action.button !== undefined ? BUTTONS[action.button] : 3;
      const motion = { code: 32 + button + mods, release: false, ...at };
      if (modes.tracking === "any" || (modes.tracking === "drag" && action.button !== undefined)) {
        return [motion];
      } else if (modes.tracking === "drag") {
        return { refused: "the program asked for motion only with a button held: give `button`" };
      } else {
        return { refused: `the program asked for no motion reports (${modes.tracking === "none" ? "no mouse reports at all" : modes.tracking === "x10" ? "presses only" : "presses, releases and the wheel"})` };
      }
    }
    case "scroll": {
      const wheel = { code: (action.direction === "up" ? 64 : 65) + mods, release: false, ...at };
      if (modes.tracking === "none") {
        return { refused: "the program asked for no mouse reports: it reads keys only" };
      } else if (modes.tracking === "x10") {
        return { refused: "the program asked for presses only (X10): the wheel is not reported" };
      } else {
        return [wheel];
      }
    }
    default:
      throw new Error(`unknown mouse action: ${JSON.stringify(action satisfies never)}`);
  }
}

/**
 * The cell under a pointer at `point` (pixels from the screen's corner, its `inset` the padding before
 * the first cell), from 1 as a program counts them: how a window that draws a screen in pixels (the
 * web) names the cell a click is on.
 */
export function cellAt(point: { x: number; y: number }, cell: { width: number; height: number }, inset: { x: number; y: number } = { x: 0, y: 0 }): { col: number; row: number } {
  return { col: Math.floor(Math.max(0, point.x - inset.x) / cell.width) + 1, row: Math.floor(Math.max(0, point.y - inset.y) / cell.height) + 1 };
}

/** The bytes a terminal sends for the action in the program's modes, or why it sends none. */
export function encodeMouse(action: MouseAction, modes: MouseModes): { bytes: string } | { refused: string } {
  const events = eventsOf(action, modes);
  if ("refused" in events) {
    return events;
  } else {
    const encoded = events.map((event) => bytesOf(event, modes));
    if (encoded.some((bytes) => bytes === undefined)) {
      return { refused: `the cell ${action.col},${action.row} is beyond what the ${modes.encoding} encoding of mouse reports can name` };
    } else {
      return { bytes: encoded.join("") };
    }
  }
}
