// The library's keybindings (pi-tui's `tui.*`, pi's `app.*`) from harness's tables alone: editing
// without letter chords (editing.ts), the chat's keys and the client's global ones (its keymap), so
// the library's components act and hint with harness's keys; the library's defaults harness gives
// other work (Ctrl+T, Ctrl+Z suspending, Ctrl+V pasting an image, Ctrl+G's editor) are unbound.
// A window installs them with its keymap; the agent with the default keymap, for an extension's
// component is drawn there once for every window that shows it: a window translates the keys its
// operator added into the defaults before they reach it (terminal-keys.ts componentBytes).
//
// pi's KeybindingsManager (its `app.*` definitions over pi-tui's) is imported by its file's path:
// pi's package exports its type alone. Its constructor reads no file (pi's keybindings.json is
// read by its `create`, never called here).

import { setKeybindings, type KeybindingsConfig } from "@earendil-works/pi-tui";
import { KeybindingsManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js";
import { CHAT_ACTIONS, globalKeys, type GlobalActionId } from "./actions.ts";
import { EDITING_KEYS } from "./editing.ts";
import { DEFAULT_KEYMAP, type Keymap } from "./policy.ts";

/** The library's keybindings of a keymap (the default one: what every window has). */
export function libraryKeybindings(keymap: Keymap = DEFAULT_KEYMAP): KeybindingsConfig {
  const global = (action: GlobalActionId): string[] => keymap.liveKeys(action).flatMap(globalKeys);
  return {
    ...EDITING_KEYS,
    "tui.input.submit": [...CHAT_ACTIONS["editor.submit"].keys],
    "tui.input.newLine": [...CHAT_ACTIONS["editor.newline"].keys],
    "app.interrupt": [...CHAT_ACTIONS["run.abort"].keys],
    "app.thinking.cycle": [...CHAT_ACTIONS["thinking.cycle"].keys],
    "app.exit": global("app.quit"),
    "app.model.select": global("model.select"),
    "app.model.cycleForward": [],
    "app.tools.expand": global("tools.expand"),
    // a component's own action (a sign-in link's copying), no global one of harness: the library's key
    "app.message.copy": ["ctrl+x"],
    "app.clear": [],
    "app.suspend": [],
    "app.clipboard.pasteImage": [],
    "app.thinking.toggle": [],
    "app.message.dequeue": [],
    // pi's built-in follow-up key, off: harness has no follow-up (a message while the model works is steering)
    "app.message.followUp": [],
    "app.editor.external": [],
    // PgUp/PgDn are the policy's (the chat's transcript.pageUp/pageDown)
    "tui.altScreen.pageUp": [],
    "tui.altScreen.pageDown": [],
    // the library's own prompt jumps and search over the screen: harness's keys (Ctrl/Alt+arrows,
    // Ctrl/Alt+F) do that work, and the library's would take them first
    "tui.altScreen.previousPrompt": [],
    "tui.altScreen.nextPrompt": [],
    "tui.altScreen.search": [],
    "tui.altScreen.searchNext": [],
    "tui.altScreen.searchPrevious": [],
    "tui.altScreen.searchClose": [],
    "tui.altScreen.top": [],
    "tui.altScreen.bottom": [],
  } as never;
}

/** The library's keybindings of a keymap, installed for this process (pi-tui's `getKeybindings()`). */
export function installKeybindings(keymap: Keymap = DEFAULT_KEYMAP): void {
  setKeybindings(new KeybindingsManager(libraryKeybindings(keymap)));
}
