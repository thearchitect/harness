// On iOS and Android a row has no tooltip, right click or middle button: a long press opens the
// same menu (ListRow's onLongPress); reordering by touch comes with the native builds.

import type { RefObject } from "react";

export type RowEvents = {
  title?: string;
  onContextMenu?: (x: number, y: number) => void;
  onMiddleClick?: () => void;
  drag?: { index?: number; onDrop: (from: number) => void };
  /** The primary button pressed on the row (no release waited for), the focus left where it is. */
  onPress?: () => void;
};

/** A phone tells a view's height by its onLayout, after the frame: nothing to read before it. */
export function layoutHeight(_node: unknown): number | undefined {
  return undefined;
}

/** A native scroll view moves only as it is told: no anchoring of its own to turn off. */
export function ownScrolling(_node: unknown): void {
  // nothing to turn off
}

/** Touch moves through lists itself; hardware keyboards come with the native builds. */
export function useListKeys(_ref: RefObject<unknown>, _onEscape?: () => void): void {
  // nothing to listen to
}

/** Whether the keyboard is in a part of the window: a phone's touch has no such focus. */
export function useFocusWithin(_ref: RefObject<unknown>): boolean {
  return false;
}

/** A step's ← and typing on its rows: phones have the back button and the field itself. */
export function useStepKeys(_ref: RefObject<unknown>, _onBack: () => void): void {
  // nothing to listen to
}

/** A phone's field scrolls as the system scrolls it. */
export type FieldKey = { key: string; code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

/** Phones: the system keyboard's keys reach the field as text; no keys of its own to take. */
export function useFieldEvents(_ref: RefObject<unknown>, _onKey: (key: FieldKey) => boolean, _onPaste: (text: string) => boolean): void {
  // nothing to listen to
}

export function caretOf(_node: unknown): number | undefined {
  return undefined; // the field's selection events tell it
}

export function selecting(_node: unknown): boolean {
  return false; // the system's own selection edits
}

export function placeCaret(_node: unknown, _at: number): void {
  // the field's selection follows its value
}

export function touchOnly(): boolean {
  return true; // a phone
}

export function keepScrollOff(_node: unknown, _off: { lines: number; columns: number }): void {
  // the system's own
}

/** Phones close a dialog by its Close button. */
export function useDialogEscape(_onEscape: () => void): void {
  // nothing to listen to
}

export type PanelKeys = { move: (delta: 1 | -1) => void; turn: (delta: 1 | -1) => void; select: (cursor: string) => void; close: () => void; cursor: () => string | undefined };

/** Touch acts on the panel's rows and tabs themselves. */
export function usePanelKeys(_ref: RefObject<unknown>, _keys: PanelKeys): void {
  // nothing to listen to
}

export function focusPanel(_panel: unknown, _cursor: string | undefined): void {
  // no keyboard to place
}

export function focusList(_label: string): boolean {
  return false;
}

export function focusMessage(): void {
  // the field takes the focus when touched
}

export function useRowEvents(_ref: RefObject<unknown>, _events: RowEvents): void {
  // nothing to listen to
}
