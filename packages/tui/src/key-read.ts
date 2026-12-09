// A terminal's key as the policy reads it (client/input/keys.ts KeyRead), from what the terminal
// sends: the kitty protocol's CSI u (its code, the base layout key when the terminal reports it),
// legacy bytes (ESC and a character for Alt, control bytes for Ctrl). The character's name is the
// key without its base layout key; the place's, the base layout key in its stead where it stands in
// for the character; where the terminal reports no place (zellij passes the protocol's first level
// only, a legacy Alt sends the layout's character), the place guessed: another script's letter by
// the standard layouts (layout-places.generated.ts), a non-US layout's punctuation at `/` and `\`.
// Names come from pi-tui: the first key of the policy a sequence matches, else pi-tui's name of it.

import { matchesKey, parseKey } from "@earendil-works/pi-tui";
import { keyNameWith, placeStandsIn, type KeyRead } from "#client/input/keys.ts";
import type { Keymap } from "#client/input/policy.ts";
import { LAYOUT_PLACES } from "./layout-places.generated.ts";

/** The punctuation non-US layouts have where the PC-101 layout has `/` and `\` (Russian – PC, German, French, Nordic…). */
const SYMBOL_PLACES: ReadonlyMap<string, string> = new Map([
  [".", "/"],
  ["-", "/"],
  ["=", "/"],
  ["!", "/"],
  ["#", "\\"],
  ["*", "\\"],
  ["'", "\\"],
]);

/** CSI u: the code, its shifted key, its base layout key; the modifiers and the event as they came. */
const KITTY = /^\x1b\[(\d+)(?::(\d*))?(?::(\d+))?((?:;\d+(?::\d+)?)?)u$/;

/** The place guessed for a character the terminal reports no place of. */
function guessedPlace(char: string): string | undefined {
  return (char.codePointAt(0) ?? 0) > 0x7f ? LAYOUT_PLACES.get(char.toLowerCase()) : SYMBOL_PLACES.get(char);
}

// characters before named keys: pi-tui also reads the legacy ESC p and ESC n as Alt+↑ and Alt+↓,
// while terminals send those as CSI sequences
const routedOrder = new WeakMap<Keymap, string[]>();

function routedKeysOf(keymap: Keymap): string[] {
  const known = routedOrder.get(keymap);
  if (known !== undefined) {
    return known;
  } else {
    const baseLength = (key: string): number => (key.endsWith("+") ? 1 : (key.split("+").at(-1)?.length ?? 0));
    const ordered = keymap.routedKeys().sort((a, b) => Number(baseLength(a) > 1) - Number(baseLength(b) > 1));
    routedOrder.set(keymap, ordered);
    return ordered;
  }
}

/** A sequence's name: the policy's key it is, else pi-tui's name of it. */
function nameOf(sequence: string, keymap: Keymap): string | undefined {
  return routedKeysOf(keymap).find((key) => matchesKey(sequence, key as never)) ?? parseKey(sequence);
}

/**
 * What a terminal's key is to the policy. Without the kitty protocol Ctrl+/ comes as 0x1f, the byte
 * of Ctrl+- too: harness reads it as Ctrl+/ (Ctrl+- is no key of harness).
 */
export function readKey(data: string, keymap: Keymap): KeyRead {
  const kitty = KITTY.exec(data);
  const chars = [...data];
  if (kitty !== null) {
    const [, code = "", shifted = "", base, tail = ""] = kitty;
    const char = String.fromCodePoint(Number(code));
    const read: KeyRead = {};
    const character = nameOf(`\x1b[${code}${shifted !== "" ? `:${shifted}` : ""}${tail}u`, keymap);
    if (character !== undefined) {
      read.character = character;
    } else {
      // a character that names no key (another script's letter)
    }
    if (base !== undefined) {
      const place = String.fromCodePoint(Number(base));
      const named = placeStandsIn(char, place) ? nameOf(`\x1b[${base}${tail}u`, keymap) : undefined;
      if (named !== undefined) {
        read.place = named;
      } else {
        // meant as typed
      }
    } else {
      const guess = guessedPlace(char);
      const named = guess !== undefined ? nameOf(`\x1b[${guess.codePointAt(0)}${tail}u`, keymap) : undefined;
      if (named !== undefined) {
        read.guessed = named;
      } else {
        // a place the terminal would have told, or nothing to guess
      }
    }
    return read;
  } else if (data === "\x1f") {
    return { character: "ctrl+/" };
  } else if (chars.length === 2 && chars[0] === "\x1b" && (chars[1] ?? "") > " " && chars[1] !== "\x7f") {
    // a legacy Alt: ESC and the character the layout types
    const char = chars[1] ?? "";
    const lower = char.toLowerCase();
    const shift = lower !== char;
    const guess = guessedPlace(char);
    const read: KeyRead = {};
    if (char <= "~") {
      read.character = keyNameWith({ ctrl: false, alt: true, shift }, lower);
    } else {
      // another script's letter: no name of its own
    }
    if (guess !== undefined) {
      read.guessed = keyNameWith({ ctrl: false, alt: true, shift }, guess);
    } else {
      // nothing to guess
    }
    return read;
  } else {
    const character = nameOf(data, keymap);
    return character !== undefined ? { character } : {};
  }
}
