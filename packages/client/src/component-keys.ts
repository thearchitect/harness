// Keys for an extension's component, drawn in the agent with the default keys (input/library-keys.ts):
// a key the operator added to an action reaches it as that action's default.

import { encodeKey, keyFromId, LEGACY } from "#terminal/keys.ts";
import type { Keymap } from "./input/policy.ts";

/**
 * A key for an extension's component (`name`: the window's name of it, `bytes`: as it came): a key
 * the operator added to an action, as the bytes of that action's default (Keymap.componentKey);
 * any other input as it came.
 */
export function componentBytes(keymap: Keymap, name: string | undefined, bytes: string): string {
  const meant = name !== undefined ? keymap.componentKey(name) : undefined;
  if (name === undefined || meant === undefined || meant === name) {
    return bytes;
  } else {
    const encoded = encodeKey(keyFromId(meant), LEGACY);
    if (encoded === undefined) {
      throw new Error(`a default key a terminal sends nothing for: ${meant}`);
    } else {
      return encoded;
    }
  }
}
