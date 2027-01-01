// The keyboard on iOS and Android: hardware keyboards (iPad, Android) map to the same actions in the
// native builds (stage 11); touch reaches every action through buttons and rows meanwhile.

import type { ActionId } from "#client/input/actions.ts";
import type { KeyRead } from "#client/input/keys.ts";
import type { Capture, ModeInputs } from "#client/input/modes.ts";
import type { Keymap } from "#client/input/policy.ts";
import type { KeyModes } from "#terminal/keys.ts";

export function listenKeys(_act: (action: ActionId) => void, _inputs: () => ModeInputs, _keymap: () => Keymap, _run: (command: string) => void): () => void {
  return () => undefined;
}

/** The keys dialog's own keys: alone, without a modifier. */
export type DialogKey = "escape" | "up" | "down" | "left" | "right" | "enter" | "backspace";

/** Whether keys can be set here: a hardware keyboard reaches the native builds in stage 11. */
export const SETS_KEYS = false;

/** The keys dialog takes keys on the web only: a phone shows its keys and removes them by touch. */
export function listenDialogKeys(_onKey: (key: { own: DialogKey } | { read: KeyRead }) => void): () => void {
  return () => undefined;
}

/** Bridged components take keys on the web only (a phone types through their key strip). */
export function listenComponentKeys(_send: (bytes: string) => void, _owner: Capture, _keymap: () => Keymap, _bracketed?: () => boolean, _modes?: () => KeyModes, _captured?: () => boolean): () => void {
  return () => undefined;
}
