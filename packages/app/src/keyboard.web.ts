// The keyboard on web: each keydown read as every client reads keys (input/keys.ts: the character it
// types, else its place; a Mac's Option by the layout seen typing) and routed by the one
// policy (input/policy.ts) in the mode the window is in — an action of the workbench, or the key of
// whoever owns the keyboard now (the message field, a dialog, a list, a captor). Keys are looked at
// on the way down (React Native Web's fields keep theirs from bubbling); the browser's own (Ctrl+C
// copying a selection, Ctrl+V pasting) are left to it.

import type { ActionId } from "#client/input/actions.ts";
import { domKeyRead, type KeyRead } from "#client/input/keys.ts";
import { modeOf, type Capture, type Mode, type ModeInputs } from "#client/input/modes.ts";
import type { Keymap } from "#client/input/policy.ts";
import { componentBytes } from "#client/component-keys.ts";
import { bracketedPaste, LEGACY, terminalKey, type KeyModes } from "#terminal/keys.ts";

/** The message field's own keys: sending and new lines are its handlers'. */
const FIELD_OWN = new Set<ActionId>(["editor.submit", "editor.newline"]);

/** Whether the browser runs on a Mac: Cmd+↑/↓ are then the transcript's beginning and end. */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The layout as this page saw it type: the character of each key (`code`) pressed without a modifier,
 * and where the browser tells it (`navigator.keyboard`, Chromium) the whole layout at once. A Mac's
 * Option composes a character (Option+N is a dead ˜): the key's own character comes from here.
 */
const layout = new Map<string, string>();

type LayoutMap = { forEach(each: (value: string, key: string) => void): void };

function readLayout(): void {
  const keyboard = (navigator as { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } }).keyboard;
  void keyboard
    ?.getLayoutMap?.()
    .then((map) => map.forEach((value, code) => layout.set(code, value)))
    .catch(() => undefined); // not allowed here (a frame): the layout comes from typing alone
}

function seen(event: KeyboardEvent): void {
  if (!event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) {
    layout.set(event.code, event.key.toLowerCase());
  } else {
    // a chord, or a key without a character: the layout is not seen in it
  }
}

/** A keydown's name in a mode: the first of its read the keymap has a key for. */
function nameOf(event: KeyboardEvent, keymap: Keymap, mode: Mode): string | undefined {
  return keymap.resolve(domKeyRead(event, MAC, layout), mode);
}

/**
 * The platform's own paste key (Cmd+V on a Mac, Ctrl+V elsewhere): the browser's paste, whose event
 * brings files and text alike. The other (Ctrl+V on a Mac, Alt+V) is harness's: it reads the clipboard.
 */
function nativePaste(event: KeyboardEvent): boolean {
  return MAC ? event.metaKey && !event.ctrlKey && !event.altKey : event.ctrlKey && !event.altKey && !event.metaKey;
}

/**
 * The workbench's keys in the window's mode (`inputs`: the UI's state): an action to `act`, a
 * command's key (/cfg:keys) to `run`.
 */
export function listenKeys(act: (action: ActionId) => void, inputs: () => ModeInputs, keymap: () => Keymap, run: (command: string) => void): () => void {
  const down = (event: KeyboardEvent): void => {
    seen(event);
    const mode = modeOf(inputs());
    const routed = keymap().route(mode, nameOf(event, keymap(), mode));
    if (routed.kind === "owner") {
      return; // the field's, the dialog's, the list's, the captor's
    } else if (routed.kind === "command") {
      event.preventDefault();
      event.stopPropagation();
      run(routed.name);
    } else if (FIELD_OWN.has(routed.action) || (routed.action === "clipboard.paste" && nativePaste(event))) {
      return; // the field sends and breaks lines; the browser pastes on the platform's own key
    } else {
      event.preventDefault();
      event.stopPropagation();
      act(routed.action);
    }
  };
  readLayout();
  window.addEventListener("keydown", down, true);
  window.addEventListener("focus", readLayout);
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("focus", readLayout);
  };
}

/** Whether keys can be set here: a browser takes them. */
export const SETS_KEYS = true;

/** The keys dialog's own keys: alone, without a modifier. */
export type DialogKey = "escape" | "up" | "down" | "left" | "right" | "enter" | "backspace";

const DIALOG_KEYS: Record<string, DialogKey> = { Escape: "escape", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "enter", Backspace: "backspace" };

/**
 * The keys dialog (/cfg:keys) takes every keydown of the window while it is drawn: its own keys
 * alone, else the key pressed, read as every key is — nothing reaches the page or the browser's own
 * keys that a page may take.
 */
export function listenDialogKeys(onKey: (key: { own: DialogKey } | { read: KeyRead }) => void): () => void {
  const down = (event: KeyboardEvent): void => {
    const own = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey ? DIALOG_KEYS[event.key] : undefined;
    seen(event);
    event.preventDefault();
    event.stopPropagation();
    onKey(own !== undefined ? { own } : { read: domKeyRead(event, MAC, layout) });
  };
  window.addEventListener("keydown", down, true);
  return () => window.removeEventListener("keydown", down, true);
}

/**
 * While a captor (an extension's component, the session's terminal) is open every key is its own,
 * as terminal bytes in the modes the program asked for (`modes`: the cursor keys' mode, the kitty
 * protocol), but its way out (listenKeys acts on that); pasted text arrives as bracketed paste where
 * `bracketed` says the program takes it. An extension's component knows the default keys alone: a
 * key the operator added to an action reaches it as that action's default (componentBytes).
 * `captured`: whether it holds the keys now, read at each key (a task's terminal given back holds
 * none from that moment, before the page draws it again).
 */
export function listenComponentKeys(send: (bytes: string) => void, owner: Capture, keymap: () => Keymap, bracketed: () => boolean = () => true, modes: () => KeyModes = () => LEGACY, captured: () => boolean = () => true): () => void {
  const onKey = (event: KeyboardEvent): void => {
    const bytes = terminalKey({ key: event.key, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey }, modes());
    const mode: Mode = { kind: "capture", owner };
    if (!captured()) {
      return; // given back: the window's keys
    } else if (keymap().route(mode, nameOf(event, keymap(), mode)).kind === "action" || bytes === undefined) {
      return; // the way out, or no key a terminal sends
    } else {
      event.preventDefault();
      event.stopPropagation();
      send(owner === "component" ? componentBytes(keymap(), nameOf(event, keymap(), mode), bytes) : bytes);
    }
  };
  const onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!captured()) {
      // given back: the page's paste
    } else if (text !== "") {
      event.preventDefault();
      send(bracketed() ? bracketedPaste(text) : text);
    } else {
      // nothing as text
    }
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("paste", onPaste, true);
  return () => {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("paste", onPaste, true);
  };
}
