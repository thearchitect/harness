// The harness_settings tools: harness's settings as the catalog lists them (protocol/settings-catalog.ts),
// read and changed by their owners on the operator's explicit request (the harness-settings skill,
// which opens them: core/skill-tools.ts). Every change carries the revision of the value it was made
// from: a value changed meanwhile is a conflict and nothing is written. The owners: the hub writes
// its own (`settings_apply`); this agent writes the defaults (their file under its lock), the
// library's settings (through the storage harness gives the library, under its lock) and
// magic-context's (magic-context/config.ts); the client of the operator's last message writes its
// own (through the hub); this agent names its own session through the library (its journal tells
// the clients). After a write of a group the agent writes itself, the hub is told
// (`settings_changed`): every client and every agent takes it at once.

import { Type, type TSchema } from "typebox";
import type { MagicContextSetting } from "#protocol/hap.ts";
import type { AgentSettingGroup } from "#protocol/hub.ts";
import { joinThinking, splitThinking } from "#protocol/model-ref.ts";
import type { RunMode } from "#protocol/state.ts";
import { SETTING_GROUPS, groupSettings, groupsOf, settingEntry, settingProblem, shownSetting, type SettingEntry, type SettingGroup } from "#protocol/settings-catalog.ts";
import { settingRevision, type SettingChange, type SettingOutcome, type SettingRow } from "#protocol/settings.ts";
import type { DEFAULTS } from "#protocol/documents/kinds.ts";
import type { DocumentFile } from "#store/document-file.ts";
import type { HubRequests } from "../host.ts";
import { mcSet, mcView, type McPaths, type ResolveRef } from "../magic-context/config.ts";
import type { OwnToolDefinition } from "../core/tool-texts.ts";

/** The groups a setting's rows are read from, and why one could not be (the client gone). */
export type SettingsRead = { rows: SettingRow[]; unavailable: { group: SettingGroup; reason: string }[] };

/** pi's settings storage (store/pi-files.ts AtomicSettingsStorage): its scope read and written under the library's lock. */
export type LibraryStorage = { withLock(scope: "global", fn: (current: string | undefined) => string | undefined): void };

export type SettingsDeps = {
  hub: HubRequests;
  settingsChanged(group: AgentSettingGroup, keys: string[]): void;
  /** The run's mode: in PLAN a change is refused whole. */
  mode(): RunMode;
  defaults: DocumentFile<typeof DEFAULTS.schema>;
  /** The hub's settings file, read here (its hub writes it). */
  hubSettings: { read(): Record<string, unknown> };
  library: LibraryStorage;
  mc(): { paths: McPaths; resolve: ResolveRef };
  /** The instruction sets a default may name. */
  instructionSets: readonly string[];
  /** This agent's own session: its name, read and set through the library (pi.getSessionName, pi.setSessionName). */
  session: { name(): string | undefined; rename(name: string): void };
};

const PLAN_REFUSAL = "PLAN mode: settings are changed in BUILD, after the operator agreed in the chat";
const BY_HAND = "changed by hand only";

/** A group's values as its owner keeps them now (undefined values: unset). */
type Values = Record<string, unknown>;

export class SettingsOwners {
  private readonly deps: SettingsDeps;

  constructor(deps: SettingsDeps) {
    this.deps = deps;
  }

  /** The rows of a group (every group: none named), those whose key or description holds `query`. */
  async list(group: SettingGroup | undefined, query: string | undefined): Promise<SettingsRead> {
    const read = await this.read(group !== undefined ? [group] : SETTING_GROUPS);
    const needle = query?.toLowerCase();
    return { ...read, rows: read.rows.filter((row) => needle === undefined || `${row.key} ${row.description}`.toLowerCase().includes(needle)) };
  }

  /** The rows of the named keys (a key in several groups: each, unless `group` names one). */
  async get(keys: readonly string[], group: SettingGroup | undefined): Promise<SettingsRead> {
    const groups = group !== undefined ? [group] : SETTING_GROUPS.filter((each) => keys.some((key) => settingEntry(each, key) !== undefined));
    const read = await this.read(groups);
    return { ...read, rows: read.rows.filter((row) => keys.includes(row.key)) };
  }

  /** Each change by its owner, over the value of its revision: an outcome each, the others applied whatever one's. */
  async set(changes: readonly SettingChange[]): Promise<SettingOutcome[]> {
    const outcomes = new Map<number, SettingOutcome>();
    const byGroup = new Map<SettingGroup, { index: number; change: SettingChange }[]>();
    changes.forEach((change, index) => {
      const groups = change.group !== undefined ? [change.group] : groupsOf(change.key);
      const group = groups[0];
      const entry = group !== undefined && groups.length === 1 ? settingEntry(group, change.key) : undefined;
      const problem = entry !== undefined ? settingProblem(entry, change.key, change.value) : undefined;
      if (this.deps.mode() === "plan") {
        outcomes.set(index, { key: change.key, group, outcome: "refused", reason: PLAN_REFUSAL });
      } else if (groups.length > 1) {
        outcomes.set(index, { key: change.key, group: undefined, outcome: "refused", reason: `${change.key} is a setting of ${groups.join(" and ")}: name its group` });
      } else if (group === undefined || entry === undefined) {
        outcomes.set(index, { key: change.key, group, outcome: "refused", reason: `no setting ${change.key}${change.group !== undefined ? ` in ${change.group}` : ""} (settings_list lists them)` });
      } else if (entry.byHand === true) {
        outcomes.set(index, { key: change.key, group, outcome: "refused", reason: BY_HAND });
      } else if (problem !== undefined) {
        outcomes.set(index, { key: change.key, group, outcome: "refused", reason: problem });
      } else {
        byGroup.set(group, [...(byGroup.get(group) ?? []), { index, change: { ...change, group } }]);
      }
    });
    for (const [group, items] of byGroup) {
      const written = await this.write(group, items.map((item) => item.change));
      items.forEach((item, position) => {
        const outcome = written[position];
        outcomes.set(item.index, outcome ?? { key: item.change.key, group, outcome: "refused", reason: "its owner answered nothing" });
      });
      const applied = written.filter((outcome) => outcome.outcome === "applied").map((outcome) => outcome.key);
      if (applied.length > 0 && (group === "defaults" || group === "agents" || group === "magic-context")) {
        this.deps.settingsChanged(group, applied);
      } else {
        // nothing written, or told by its owner (the hub, the client; the session: its journal)
      }
    }
    return changes.map((_, index) => outcomes.get(index) ?? { key: changes[index]?.key ?? "", group: undefined, outcome: "refused", reason: "not changed" });
  }

  /* ----- reading ----- */

  private async read(groups: readonly SettingGroup[]): Promise<SettingsRead> {
    const rows: SettingRow[] = [];
    const unavailable: SettingsRead["unavailable"] = [];
    for (const group of groups) {
      try {
        rows.push(...rowsOf(group, await this.values(group)));
      } catch (error) {
        unavailable.push({ group, reason: error instanceof Error ? error.message : String(error) });
        rows.push(...rowsOf(group, undefined));
      }
    }
    return { rows, unavailable };
  }

  /** A group's values now, from its owner. */
  private async values(group: SettingGroup): Promise<Values> {
    switch (group) {
      case "hub":
        return this.deps.hubSettings.read();
      case "defaults":
        return { ...this.deps.defaults.read() };
      case "agents":
        return this.libraryValues();
      case "magic-context":
        return this.mcValues();
      case "client":
        return (await this.deps.hub.request("session_client_settings_get", {})).values;
      case "session":
        return { "session.name": this.deps.session.name() };
      default:
        throw new Error(`unknown group ${String(group satisfies never)}`);
    }
  }

  /** The user's file of the library's settings, as it is now (its global scope). */
  private libraryValues(): Values {
    let raw: string | undefined;
    this.deps.library.withLock("global", (current) => {
      raw = current;
      return undefined;
    });
    return raw !== undefined && raw.trim() !== "" ? (JSON.parse(raw) as Values) : {};
  }

  /** magic-context's setting as the panel shows it: the historian's model as its reference (or exact model) with its level. */
  private mcValues(): Values {
    const view = mcView(this.deps.mc().paths);
    const model = (shown: { model: string | undefined; thinking?: string; ref?: string; source: string }): string | undefined =>
      shown.source === "default" || shown.model === undefined ? undefined : joinThinking(shown.ref ?? shown.model, shown.thinking);
    return { historian: model(view.historian) };
  }

  /* ----- writing ----- */

  private async write(group: SettingGroup, changes: SettingChange[]): Promise<SettingOutcome[]> {
    switch (group) {
      case "hub":
        return (await this.deps.hub.request("settings_apply", { changes })).outcomes;
      case "defaults":
        return this.writeDefaults(changes);
      case "agents":
        return this.writeLibrary(changes);
      case "magic-context":
        return this.writeMc(changes);
      case "client":
        return this.writeClient(changes);
      case "session":
        return this.writeSession(changes);
      default:
        throw new Error(`unknown group ${String(group satisfies never)}`);
    }
  }

  /** The defaults, in one step under their file's lock: each change over the value it was made from. */
  private writeDefaults(changes: SettingChange[]): SettingOutcome[] {
    let outcomes: SettingOutcome[] = [];
    try {
      this.deps.defaults.update((current) => {
        const next: Values = { ...current };
        outcomes = changes.map((change) => {
          if (change.key === "instructions" && change.value !== undefined && !this.deps.instructionSets.includes(String(change.value))) {
            return { key: change.key, group: "defaults", outcome: "refused", reason: `no instruction set ${String(change.value)} (${this.deps.instructionSets.join(", ")})` };
          } else {
            return applyOver(next, "defaults", change);
          }
        });
        return next as typeof current;
      });
      return outcomes;
    } catch (error) {
      return refuseAll(changes, "defaults", error);
    }
  }

  /** The library's settings, in one step under the library's lock on its file: each over the value it was made from. */
  private writeLibrary(changes: SettingChange[]): SettingOutcome[] {
    let outcomes: SettingOutcome[] = [];
    try {
      this.deps.library.withLock("global", (raw) => {
        const next: Values = raw !== undefined && raw.trim() !== "" ? (JSON.parse(raw) as Values) : {};
        outcomes = changes.map((change) => applyOver(next, "agents", change));
        return outcomes.some((outcome) => outcome.outcome === "applied") ? `${JSON.stringify(next, null, 2)}\n` : undefined;
      });
      return outcomes;
    } catch (error) {
      return refuseAll(changes, "agents", error);
    }
  }

  /** magic-context's, one by one through its own writer (the panel's): a setting the project's file has is refused there. */
  private writeMc(changes: SettingChange[]): SettingOutcome[] {
    return changes.map((change): SettingOutcome => {
      const now = this.mcValues()[change.key];
      if (settingRevision(now) !== change.ifRevision) {
        return { key: change.key, group: "magic-context", outcome: "conflict", value: now, revision: settingRevision(now) };
      } else if (change.value === undefined) {
        return { key: change.key, group: "magic-context", outcome: "refused", reason: "magic-context's settings are chosen, not removed: name another value" };
      } else {
        try {
          const { paths, resolve } = this.deps.mc();
          mcSet(paths, mcSetting(change.key, change.value), resolve);
          const value = this.mcValues()[change.key];
          return { key: change.key, group: "magic-context", outcome: "applied", value, revision: settingRevision(value) };
        } catch (error) {
          return { key: change.key, group: "magic-context", outcome: "refused", reason: error instanceof Error ? error.message : String(error) };
        }
      }
    });
  }

  /** This session's name, one by one over the name read: never emptied (the library clears a title with an empty name). */
  private writeSession(changes: SettingChange[]): SettingOutcome[] {
    return changes.map((change): SettingOutcome => {
      const now = this.deps.session.name();
      const name = typeof change.value === "string" ? change.value.trim() : "";
      if (settingRevision(now) !== change.ifRevision) {
        return { key: change.key, group: "session", outcome: "conflict", value: now, revision: settingRevision(now) };
      } else if (name === "") {
        return { key: change.key, group: "session", outcome: "refused", reason: "a session's name is never empty: name one" };
      } else {
        try {
          this.deps.session.rename(name);
          // the name as the library keeps it (its line breaks made spaces)
          const value = this.deps.session.name();
          return { key: change.key, group: "session", outcome: "applied", value, revision: settingRevision(value) };
        } catch (error) {
          return { key: change.key, group: "session", outcome: "refused", reason: error instanceof Error ? error.message : String(error) };
        }
      }
    });
  }

  /** The client of the operator's last message applies them to its store; gone, every change is refused with why. */
  private async writeClient(changes: SettingChange[]): Promise<SettingOutcome[]> {
    try {
      const { client, outcomes } = await this.deps.hub.request("session_client_settings_set", { changes });
      return outcomes.map((outcome) => (outcome.outcome === "applied" ? { ...outcome, client } : outcome));
    } catch (error) {
      return refuseAll(changes, "client", error);
    }
  }
}

/** A change applied to a group's values over the value it was made from (a conflict changes nothing). */
function applyOver(values: Values, group: SettingGroup, change: SettingChange): SettingOutcome {
  const now = values[change.key];
  if (settingRevision(now) !== change.ifRevision) {
    return { key: change.key, group, outcome: "conflict", value: now, revision: settingRevision(now) };
  } else {
    if (change.value === undefined) {
      delete values[change.key];
    } else {
      values[change.key] = change.value;
    }
    return { key: change.key, group, outcome: "applied", value: change.value, revision: settingRevision(change.value) };
  }
}

function refuseAll(changes: readonly SettingChange[], group: SettingGroup, error: unknown): SettingOutcome[] {
  const reason = error instanceof Error ? error.message : String(error);
  return changes.map((change) => ({ key: change.key, group, outcome: "refused", reason }));
}

/** A value of magic-context's group as its panel's setting: the historian's model reference with its level. */
function mcSetting(key: string, value: unknown): MagicContextSetting {
  if (key === "historian") {
    const { base, thinking } = splitThinking(String(value));
    return { key, choice: { ref: base, ...(thinking !== undefined ? { thinking } : {}) } };
  } else {
    throw new Error(`no magic-context setting ${key}`);
  }
}

/**
 * A group's rows: every entry with its value now (a secret's masked); a family of keys has a row for
 * each key of it set, or one for its form when none is. No values (the owner could not be asked):
 * the rows without them.
 */
function rowsOf(group: SettingGroup, values: Values | undefined): SettingRow[] {
  return groupSettings(group).flatMap((entry) => {
    const keys = entry.pattern !== undefined ? Object.keys(values ?? {}).filter((key) => entry.pattern?.test(key) === true) : [entry.key];
    return (keys.length > 0 ? keys : [entry.key]).map((key) => row(entry, key, values));
  });
}

function row(entry: SettingEntry, key: string, values: Values | undefined): SettingRow {
  const value = values?.[key];
  return {
    key,
    group: entry.group,
    ...(value !== undefined ? { value: shownSetting(entry, value) } : {}),
    revision: settingRevision(value),
    ...(entry.default !== undefined ? { default: entry.default } : {}),
    description: entry.description,
    ...(entry.byHand === true ? { byHand: true as const } : {}),
  };
}

/* ----- the tools ----- */

export const SETTINGS_NAMESPACE = { name: "harness_settings" };

const Group = Type.Union(SETTING_GROUPS.map((group) => Type.Literal(group)));
const Row = Type.Object({
  key: Type.String(),
  group: Group,
  value: Type.Optional(Type.Unknown()),
  revision: Type.String(),
  default: Type.Optional(Type.Unknown()),
  description: Type.String(),
  byHand: Type.Optional(Type.Boolean()),
});
const ReadOutput = Type.Object({ rows: Type.Array(Row), unavailable: Type.Array(Type.Object({ group: Group, reason: Type.String() })) });
const Outcome = Type.Object({
  key: Type.String(),
  group: Type.Optional(Group),
  outcome: Type.Union([Type.Literal("applied"), Type.Literal("conflict"), Type.Literal("refused")]),
  value: Type.Optional(Type.Unknown()),
  revision: Type.Optional(Type.String()),
  client: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
});

/** A read's answer: its rows as text for the model, and whole for scripts. */
function readResult(read: SettingsRead): { content: { type: "text"; text: string }[]; details: undefined; structuredContent: never } {
  const lines = read.rows.map((each) => `${each.group} ${each.key}: ${each.value !== undefined ? JSON.stringify(each.value) : "(unset)"}${each.byHand === true ? " [by hand]" : ""} — ${each.description}`);
  const missing = read.unavailable.map((each) => `${each.group}: no values — ${each.reason}`);
  return { content: [{ type: "text", text: [...lines, ...missing].join("\n") }], details: undefined, structuredContent: read as never };
}

/** The three tools of the namespace, their texts the instruction set's. */
export function settingsTools(owners: SettingsOwners): OwnToolDefinition<TSchema>[] {
  return [
    {
      name: "settings_list",
      label: "Settings",
      parameters: Type.Object({ group: Type.Optional(Group), query: Type.Optional(Type.String()) }),
      outputSchema: ReadOutput,
      exposure: "codemode",
      namespace: SETTINGS_NAMESPACE,
      annotations: { readOnlyHint: true, openWorldHint: false },
      async execute(_id, params: { group?: SettingGroup; query?: string }) {
        return readResult(await owners.list(params.group, params.query));
      },
    },
    {
      name: "settings_get",
      label: "Settings",
      parameters: Type.Object({ keys: Type.Array(Type.String(), { minItems: 1 }), group: Type.Optional(Group) }),
      outputSchema: ReadOutput,
      exposure: "codemode",
      namespace: SETTINGS_NAMESPACE,
      annotations: { readOnlyHint: true, openWorldHint: false },
      async execute(_id, params: { keys: string[]; group?: SettingGroup }) {
        return readResult(await owners.get(params.keys, params.group));
      },
    },
    {
      name: "settings_set",
      label: "Change settings",
      parameters: Type.Object({
        changes: Type.Array(
          Type.Object({ key: Type.String(), group: Type.Optional(Group), value: Type.Optional(Type.Unknown()), ifRevision: Type.String() }),
          { minItems: 1 },
        ),
      }),
      outputSchema: Type.Object({ outcomes: Type.Array(Outcome) }),
      exposure: "codemode",
      namespace: SETTINGS_NAMESPACE,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      async execute(_id, params: { changes: SettingChange[] }) {
        const outcomes = await owners.set(params.changes);
        const text = outcomes
          .map((outcome) => {
            switch (outcome.outcome) {
              case "applied":
                return `${outcome.key}: applied${outcome.client !== undefined ? ` in client ${outcome.client}` : ""}`;
              case "conflict":
                return `${outcome.key}: conflict — changed meanwhile, now ${outcome.value !== undefined ? JSON.stringify(outcome.value) : "(unset)"} (revision ${outcome.revision})`;
              case "refused":
                return `${outcome.key}: refused — ${outcome.reason}`;
              default:
                throw new Error(`unknown outcome ${JSON.stringify(outcome satisfies never)}`);
            }
          })
          .join("\n");
        return { content: [{ type: "text", text }], details: undefined, structuredContent: { outcomes } as never };
      },
    },
  ] as OwnToolDefinition<TSchema>[];
}
