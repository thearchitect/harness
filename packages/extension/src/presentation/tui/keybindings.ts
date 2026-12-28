// The library's keybindings installed for this process: pi-tui's `getKeybindings()`, which pi's
// components read to act and to hint, in a window (its keymap's table) and in the agent, where
// extensions' components are drawn (the default keymap's). The table is the client's
// (client/input/library-keys.ts), plain data; installing it needs pi, which the isomorphic client
// does not import.
//
// pi's KeybindingsManager (its `app.*` definitions over pi-tui's) is imported by its file's path:
// pi's package exports its type alone. Its constructor reads no file (pi's keybindings.json is
// read by its `create`, never called here).

import { setKeybindings, type KeybindingsConfig } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";

/** `bindings` (an action's id, its keys' names) over pi's definitions, as this process's keybindings. */
export function installKeybindings(bindings: Record<string, string[]>): void {
  setKeybindings(new KeybindingsManager(bindings as KeybindingsConfig));
}
