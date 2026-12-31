// Browser details of a row (plan 10.1): its tooltip, the context menu on right click, closing with
// the middle button, reordering by dragging. React Native Web passes none of these through, so the
// row's DOM node gets the listeners itself.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export type RowEvents = {
  title?: string;
  onContextMenu?: (x: number, y: number) => void;
  onMiddleClick?: () => void;
  /** Reordering: this row's place when it is dragged (none: it is not, only dropped onto), and what to do when another row is dropped on it. */
  drag?: { index?: number; onDrop: (from: number) => void };
  /** The primary button pressed on the row (no release waited for), the focus left where it is (a field the press opens keeps it). */
  onPress?: () => void;
};

const DRAG_TYPE = "application/x-harness-row";

/**
 * A node's height as laid out now, read in the frame being laid out (a phone's comes by onLayout):
 * fractional, as the page lays it out (rounded heights would add up to another length than the page's).
 */
export function layoutHeight(node: unknown): number | undefined {
  return node instanceof HTMLElement ? node.getBoundingClientRect().height : undefined;
}

/**
 * A scrollable node whose place its own model decides (the transcript's): the browser's scroll
 * anchoring, which moves the place itself when content above changes height, is off.
 */
export function ownScrolling(node: unknown): void {
  const element = node as HTMLElement | null | undefined;
  if (element !== null && element !== undefined && element.style !== undefined) {
    element.style.overflowAnchor = "none";
  } else {
    // not a page's node
  }
}

/**
 * A list's keyboard: ↑/↓ move the focus between its rows, Space and Enter press the focused row,
 * Esc hands the keyboard back to the message field. A field in the list (data-list-row) is a row
 * too: ↑/↓ leave it, every other key is its own.
 */
export function useListKeys(ref: RefObject<unknown>, onEscape: () => void = focusMessage): void {
  // the newest handler, read when the key comes: the listener stays the same across renders
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // in the commit that draws the list: a key pressed as it appears is the list's
  useLayoutEffect(() => {
    const node = ref.current as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      const keydown = (event: KeyboardEvent): void => {
        const rows = [...node.querySelectorAll<HTMLElement>("[role=button], [data-list-row]")];
        const index = rows.indexOf(document.activeElement as HTMLElement);
        const field = rows[index]?.hasAttribute("data-list-row") === true;
        if (index < 0) {
          return; // the focus is not on a row of this list
        } else if (field && event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Escape") {
          return; // typing, the cursor's moves, Enter: the field's own
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          rows[(index + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length]?.focus();
        } else if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          rows[index]?.click();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          escape.current();
        } else {
          // a key of the page
        }
      };
      node.addEventListener("keydown", keydown);
      return () => node.removeEventListener("keydown", keydown);
    }
  }, [ref]);
}

/** What the panel's keys do: its cursor is the workbench's (`cursor`, now), the focus follows it (focusPanel). */
export type PanelKeys = { move: (delta: 1 | -1) => void; turn: (delta: 1 | -1) => void; select: (cursor: string) => void; close: () => void; cursor: () => string | undefined };

/**
 * The panel's keyboard: ↑/↓ move its cursor among the open tab's rows, ←/→ show the tab beside on
 * its own row (in a field they are the field's), Space and Enter press the focused row, Esc closes it. A focus that comes by itself (a
 * click into a field, Tab) takes the cursor along. The focus moves with the key, not with the next
 * drawing: Enter pressed right after an arrow would else press the row left.
 */
export function usePanelKeys(ref: RefObject<unknown>, keys: PanelKeys): void {
  // the newest handlers, read when the key comes: the listeners stay the same across renders
  const now = useRef(keys);
  now.current = keys;
  // in the commit that draws the panel: a key pressed as it appears is the panel's
  useLayoutEffect(() => {
    const node = ref.current as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      const step = (delta: 1 | -1): void => {
        now.current.move(delta);
        focusPanel(node, now.current.cursor());
      };
      const acts = (event: KeyboardEvent, target: HTMLElement): (() => void) | undefined => {
        const field = target.hasAttribute("data-list-row");
        switch (event.key) {
          case "Escape":
            return () => now.current.close();
          case "ArrowDown":
            return () => step(1);
          case "ArrowUp":
            return () => step(-1);
          case "ArrowRight":
            return field ? undefined : () => now.current.turn(1);
          case "ArrowLeft":
            return field ? undefined : () => now.current.turn(-1);
          case " ":
          case "Enter":
            return field ? undefined : () => target.click();
          default:
            return undefined; // a key of the page, or typing in a field
        }
      };
      const keydown = (event: KeyboardEvent): void => {
        const act = event.target instanceof HTMLElement ? acts(event, event.target) : undefined;
        if (act !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          act();
        } else {
          // not the panel's
        }
      };
      const focusin = (event: FocusEvent): void => {
        const row = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-panel-row]")?.dataset.panelRow : undefined;
        if (row !== undefined) {
          now.current.select(row);
        } else {
          // the panel's own space
        }
      };
      node.addEventListener("keydown", keydown);
      node.addEventListener("focusin", focusin);
      return () => {
        node.removeEventListener("keydown", keydown);
        node.removeEventListener("focusin", focusin);
      };
    }
  }, [ref]);
}

/** The keyboard onto the panel's cursor: a row (its field, when it is one); none, the panel's own space. */
export function focusPanel(panel: unknown, cursor: string | undefined): void {
  const row = panel instanceof HTMLElement ? [...panel.querySelectorAll<HTMLElement>("[data-panel-row]")].find((each) => each.dataset.panelRow === cursor) : undefined;
  row?.querySelector<HTMLElement>("[data-list-row], [role=button]")?.focus();
}

/**
 * A step's keys besides the list's (a login step): ← on a row goes back, typing on a row goes to the
 * step's field at once (the character lands in it).
 */
export function useStepKeys(ref: RefObject<unknown>, onBack: () => void): void {
  // the newest onBack, read when the key comes: the listener stays the same across renders
  const back = useRef(onBack);
  back.current = onBack;
  // in the commit that draws the step: a key pressed as it appears is the step's
  useLayoutEffect(() => {
    const node = ref.current as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      const keydown = (event: KeyboardEvent): void => {
        const active = document.activeElement as HTMLElement | null;
        const inField = active?.hasAttribute("data-list-row") === true;
        if (inField || active === null || !node.contains(active)) {
          return; // the field's keys, or the focus is elsewhere
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          back.current();
        } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && event.key !== " ") {
          node.querySelector<HTMLElement>("[data-list-row]")?.focus();
        } else {
          // the list's keys
        }
      };
      node.addEventListener("keydown", keydown);
      return () => node.removeEventListener("keydown", keydown);
    }
  }, [ref]);
}

/** Whether the focus is in a part of the window (the strip over a narrow screen goes when it leaves). */
export function useFocusWithin(ref: RefObject<unknown>): boolean {
  const [within, setWithin] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      const update = (): void => setWithin(node.contains(document.activeElement));
      // the focus has left once the event is over (focusout comes before the next element has it)
      const left = (): void => void setTimeout(update, 0);
      node.addEventListener("focusin", update);
      node.addEventListener("focusout", left);
      return () => {
        node.removeEventListener("focusin", update);
        node.removeEventListener("focusout", left);
      };
    }
  }, [ref]);
  return within;
}

/**
 * A dialog owns the keyboard (input/policy.ts): Esc closes it wherever the focus is, unless a list or
 * a field in it took the key already.
 */
export function useDialogEscape(onEscape: () => void): void {
  // the newest onEscape, read when the key comes: the listener stays the same across renders
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useLayoutEffect(() => {
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        escape.current();
      } else {
        // another key, or taken by the dialog's list or field
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
}

/**
 * A field's scroll so that its cursor keeps `lines` lines (a multi-line field) or `columns`
 * characters (a single-line one) from the edges while the text goes on; at the text's ends it comes
 * to the edge. Called when the cursor moves; the field's font is monospace.
 */
/** A key as the chat field reads it: by its name and its place, with its modifiers. */
export type FieldKey = { key: string; code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

/**
 * The chat field's own keys and pastes, on its DOM field: `onKey` true takes the key (the browser
 * does nothing with it), `onPaste` true takes pasted text. Files pasted stay the page's.
 */
export function useFieldEvents(ref: RefObject<unknown>, onKey: (key: FieldKey) => boolean, onPaste: (text: string) => boolean): void {
  // the newest handlers, read when the event comes: the listeners stay the same across renders (one
  // taken off and put back between two keys would let a key reach the native field unread)
  const handlers = useRef({ onKey, onPaste });
  handlers.current = { onKey, onPaste };
  useLayoutEffect(() => {
    const node = ref.current as HTMLTextAreaElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      const keydown = (event: KeyboardEvent): void => {
        if (event.isComposing) {
          return; // an input method composes: its keys are its own
        } else if (handlers.current.onKey({ key: event.key, code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey })) {
          event.preventDefault();
          event.stopPropagation();
        } else {
          // the native field's
        }
      };
      const paste = (event: ClipboardEvent): void => {
        const files = event.clipboardData?.files.length ?? 0;
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (files === 0 && text !== "" && handlers.current.onPaste(text)) {
          event.preventDefault();
          event.stopPropagation();
        } else {
          // files are the page's; nothing as text
        }
      };
      node.addEventListener("keydown", keydown);
      node.addEventListener("paste", paste);
      return () => {
        node.removeEventListener("keydown", keydown);
        node.removeEventListener("paste", paste);
      };
    }
  }, [ref]);
}

/** Where a DOM field's cursor is; undefined where there is no DOM field. */
export function caretOf(node: unknown): number | undefined {
  const field = node as HTMLTextAreaElement | null;
  return field !== null && typeof field.selectionStart === "number" ? field.selectionStart : undefined;
}

/** Whether some of a DOM field's text is selected (its own edits then act on the selection). */
export function selecting(node: unknown): boolean {
  const field = node as HTMLTextAreaElement | null;
  return field !== null && typeof field.selectionStart === "number" && field.selectionStart !== field.selectionEnd;
}

/** Puts a DOM field's cursor at `at`. */
export function placeCaret(node: unknown, at: number): void {
  const field = node as HTMLTextAreaElement | null;
  if (field !== null && typeof field.setSelectionRange === "function") {
    field.setSelectionRange(at, at);
  } else {
    // no DOM field
  }
}

/** A device without a keyboard of its own (a phone's browser): the field's buttons show. */
export function touchOnly(): boolean {
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches && !matchMedia("(pointer: fine)").matches;
}

export function keepScrollOff(node: unknown, off: { lines: number; columns: number }): void {
  const field = node as HTMLInputElement | HTMLTextAreaElement | null;
  if (field === null || typeof field.selectionStart !== "number") {
    return; // not a DOM field
  } else {
    const caret = field.selectionStart ?? 0;
    const style = getComputedStyle(field);
    if (field instanceof HTMLTextAreaElement) {
      const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.2;
      const line = field.value.slice(0, caret).split("\n").length - 1;
      const top = (line - off.lines) * lineHeight;
      const bottom = (line + 1 + off.lines) * lineHeight;
      if (top < field.scrollTop) {
        field.scrollTop = Math.max(0, top);
      } else if (bottom > field.scrollTop + field.clientHeight) {
        field.scrollTop = bottom - field.clientHeight;
      } else {
        // the cursor has its lines around it
      }
    } else {
      const column = field.value.length > 0 ? field.scrollWidth / Math.max(field.value.length + 1, 1) : 0;
      const left = (caret - off.columns) * column;
      const right = (caret + 1 + off.columns) * column;
      if (left < field.scrollLeft) {
        field.scrollLeft = Math.max(0, left);
      } else if (right > field.scrollLeft + field.clientWidth) {
        field.scrollLeft = right - field.clientWidth;
      } else {
        // the cursor has its columns around it
      }
    }
  }
}

/** The keyboard into a list (by its accessible name): on its selected row, else its first. */
export function focusList(label: string): boolean {
  const list = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  const row = list?.querySelector<HTMLElement>("[role=button][aria-selected=true]") ?? list?.querySelector<HTMLElement>("[role=button]");
  if (row !== null && row !== undefined) {
    row.focus();
    return true;
  } else {
    return false;
  }
}

/** The keyboard back to the message field. */
export function focusMessage(): void {
  document.querySelector<HTMLElement>('[aria-label="Message"]')?.focus();
}

export function useRowEvents(ref: RefObject<unknown>, events: RowEvents): void {
  const { title, onContextMenu, onMiddleClick, drag, onPress } = events;
  useEffect(() => {
    const node = ref.current as HTMLElement | null;
    if (node === null || typeof node.addEventListener !== "function") {
      return undefined;
    } else {
      if (title !== undefined) {
        node.title = title;
      } else {
        node.removeAttribute("title");
      }
      const contextmenu = (event: MouseEvent): void => {
        if (onContextMenu !== undefined) {
          event.preventDefault();
          onContextMenu(event.clientX, event.clientY);
        } else {
          // the browser's own menu
        }
      };
      const auxclick = (event: MouseEvent): void => {
        if (event.button === 1 && onMiddleClick !== undefined) {
          event.preventDefault();
          onMiddleClick();
        } else {
          // another button
        }
      };
      const mousedown = (event: MouseEvent): void => {
        if (event.button === 0 && onPress !== undefined) {
          event.preventDefault(); // the browser's own move of the focus would take it from the field opening
          onPress();
        } else {
          // another button, or nothing to do on a press
        }
      };
      const dragstart = (event: DragEvent): void => {
        event.dataTransfer?.setData(DRAG_TYPE, String(drag?.index ?? -1));
      };
      const dragover = (event: DragEvent): void => {
        if (event.dataTransfer?.types.includes(DRAG_TYPE) === true) {
          event.preventDefault();
        } else {
          // not a row
        }
      };
      const drop = (event: DragEvent): void => {
        const from = Number(event.dataTransfer?.getData(DRAG_TYPE) ?? "-1");
        if (drag !== undefined && from >= 0 && from !== drag.index) {
          event.preventDefault();
          drag.onDrop(from);
        } else {
          // dropped on itself, or not a row
        }
      };
      node.draggable = drag?.index !== undefined;
      node.addEventListener("contextmenu", contextmenu);
      node.addEventListener("auxclick", auxclick);
      node.addEventListener("mousedown", mousedown);
      node.addEventListener("dragstart", dragstart);
      node.addEventListener("dragover", dragover);
      node.addEventListener("drop", drop);
      return () => {
        node.removeEventListener("contextmenu", contextmenu);
        node.removeEventListener("auxclick", auxclick);
        node.removeEventListener("mousedown", mousedown);
        node.removeEventListener("dragstart", dragstart);
        node.removeEventListener("dragover", dragover);
        node.removeEventListener("drop", drop);
      };
    }
  }, [ref, title, onContextMenu, onMiddleClick, drag?.index, drag?.onDrop, onPress]);
}
