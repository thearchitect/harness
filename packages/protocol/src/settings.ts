// A setting's revision: a hash of its value as JSON. A client changes a setting from the value it
// has (settings_set ifRevision); the hub refuses with `conflict` when another client changed it
// meanwhile, and the client applies its change to the current value again.

import type { SettingGroup } from "./settings-catalog.ts";

/**
 * A setting as the agent's tools show it: its value (a secret's masked; none: unset), the revision of
 * that value (a change carries it back), its default, what it does, whether it is changed by hand only.
 */
export type SettingRow = {
  key: string;
  group: SettingGroup;
  value?: unknown;
  revision: string;
  default?: unknown;
  description: string;
  byHand?: true;
};

/** A change of one setting, made from the value of `ifRevision`; `group` names it where the key is in several. */
export type SettingChange = { key: string; group?: SettingGroup; value: unknown; ifRevision: string };

/**
 * What became of a change: `applied` (its value now, and where: `client`, the client that applied it),
 * `conflict` (the value now, changed meanwhile: nothing written), `refused` (why: nothing written).
 */
export type SettingOutcome =
  | { key: string; group: SettingGroup; outcome: "applied"; value?: unknown; revision: string; client?: string }
  | { key: string; group: SettingGroup; outcome: "conflict"; value?: unknown; revision: string }
  | { key: string; group: SettingGroup | undefined; outcome: "refused"; reason: string };

/** FNV-1a (32 bits) of the value's JSON; `undefined` (no value) has its own revision. */
export function settingRevision(value: unknown): string {
  const text = value === undefined ? "\u0000undefined" : JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
