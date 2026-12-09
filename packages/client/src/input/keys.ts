// How a client reads a key, the same in every client (docs/operations/keys.md): a key is the
// character it types; where that character cannot name a key — another script's letter, a
// composed character, a non-US layout's punctuation — it is the key at its place (the physical key of
// the PC-101 layout: a browser's `code`, the kitty protocol's base layout key); where the terminal
// does not tell the place, the place harness guesses (tui/key-read.ts). A read holds those names;
// the keymap takes the first it has a key for (policy.ts Keymap.resolve). Names are pi-tui's:
// `ctrl+n`, `alt+/`, `shift+tab`, `ctrl+pageDown`.

/** A key as a client read it: the names of its character, of its place, of the place guessed for it. */
export type KeyRead = { character?: string; place?: string; guessed?: string };

/** What a keydown carries, as far as naming it goes. */
export type DomKey = { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };

/** A browser's layout as it was seen typing: the character each key (`code`) types without modifiers. */
export type DomLayout = ReadonlyMap<string, string>;

const NAMED: Record<string, string> = {
  Escape: "escape",
  Enter: "enter",
  NumpadEnter: "enter",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "pageUp",
  PageDown: "pageDown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Space: "space",
};

const PUNCTUATION: Record<string, string> = {
  Slash: "/",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Comma: ",",
  Period: ".",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
};

/** A character that names a key: one printable ASCII character but the space. */
function nameable(char: string | undefined): char is string {
  return char !== undefined && char.length === 1 && char > " " && char <= "~";
}

const isLetterOrDigit = (char: string): boolean => /^[a-zA-Z0-9]$/.test(char);

/**
 * Whether a key's place stands in for the character its layout types: a character that names no key
 * (another script's letter, a composed one, none at all), or a symbol at another symbol's place (a
 * non-US layout's punctuation). A Latin letter or digit, and a symbol at a letter's place, are meant
 * as typed (Dvorak, Colemak, AZERTY).
 */
export function placeStandsIn(character: string | undefined, place: string): boolean {
  if (!nameable(character)) {
    return true;
  } else if (isLetterOrDigit(character)) {
    return false;
  } else {
    return !isLetterOrDigit(place);
  }
}

/** A name of pi-tui's: the modifiers in its order, then the key. */
export function keyNameWith(mods: { ctrl: boolean; alt: boolean; shift: boolean }, key: string): string {
  return [mods.ctrl ? "ctrl" : "", mods.alt ? "alt" : "", mods.shift ? "shift" : "", key].filter((part) => part !== "").join("+");
}

/** The character key at a place (`code`), as the PC-101 layout types it. */
function placeOf(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3).toLowerCase();
  } else if (/^Digit\d$/.test(code)) {
    return code.slice(5);
  } else {
    return PUNCTUATION[code];
  }
}

/** A Mac's Cmd+↑/↓: the beginning and the end of a document there, so the transcript's. */
const MAC_COMMAND: Record<string, string> = { up: "ctrl+home", down: "ctrl+end" };

/**
 * A keydown as the policy reads it; Cmd counts as Ctrl (a Mac's Cmd+N is the workbench's Ctrl+N), but
 * on a Mac Cmd+↑/↓ alone are Ctrl+Home/End, as they are in its documents. A Mac's Option composes a
 * character (Option+N is a dead ˜): the character of its key is then the one `layout` saw it type.
 * Shift names a named key's chord and a letter's with a modifier; a symbol carries its Shift.
 */
export function domKeyRead(event: DomKey, mac = false, layout: DomLayout = new Map()): KeyRead {
  const ctrl = event.ctrlKey || event.metaKey;
  const modified = ctrl || event.altKey;
  const named = NAMED[event.code] ?? NAMED[event.key];
  const place = placeOf(event.code);
  if (named !== undefined) {
    const command = mac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey ? MAC_COMMAND[named] : undefined;
    return { character: command ?? keyNameWith({ ctrl, alt: event.altKey, shift: event.shiftKey }, named) };
  } else {
    const typed = event.key.length === 1 ? event.key : undefined;
    const seen = layout.get(event.code);
    // a character it types, or the one its key types without the modifier that composed another
    const character = nameable(typed) ? typed : event.altKey && nameable(seen) ? seen : undefined;
    const read: KeyRead = {};
    if (character !== undefined) {
      const letter = /^[a-zA-Z]$/.test(character);
      read.character = keyNameWith({ ctrl, alt: event.altKey, shift: letter && event.shiftKey && modified }, character.toLowerCase());
    } else {
      // no character that names a key: its place does
    }
    if (place !== undefined && placeStandsIn(character ?? typed, place)) {
      read.place = keyNameWith({ ctrl, alt: event.altKey, shift: event.shiftKey && modified }, place);
    } else {
      // meant as typed, or no character key
    }
    return read;
  }
}
