// Every setting harness knows, in one place: its key, its group (whose it is), the schema of its
// value, its default, what it does, and whether it is a secret, changed by hand only or never shown
// (a setting of the configuration alone). Every write path checks a change here — the panel through
// the hub, its UI tab, /cfg:keys and the store of a client, the agent's harness_settings tools — and
// docs/operations/settings.md lists the same keys with the same defaults, but those never shown,
// which neither it nor the agent's tools name (settings-catalog.test.ts).
//
// The groups and their owners: `hub` — the hub's ~/.harness/hub/settings.json, written by the hub;
// `defaults` — ~/.harness/hub/defaults.json, written by any agent under its lock; `agents` — the
// library's ~/.harness/agent/settings.json, written through the storage harness gives it;
// `magic-context` — harness's ~/.harness/magic-context/magic-context.jsonc (magic-context/config.ts); `client` —
// each client's own store; `session` — the name of the agent's own session, written by that agent
// through the library (its journal), which clients see through the journal. A group of a project's
// files may join later as one more group.

import { Type, type TSchema } from "typebox";
import { Value } from "typebox/value";

export type SettingGroup = "hub" | "defaults" | "agents" | "magic-context" | "client" | "session";

/** Days the logs of agents' commands and tasks are kept by default (`commands.logRetentionDays`). */
export const COMMAND_LOG_RETENTION_DAYS = 30;

export const SETTING_GROUPS: readonly SettingGroup[] = ["hub", "defaults", "agents", "magic-context", "client", "session"];

export type SettingEntry = {
  /** The key as its owner keeps it; a family of keys (`pattern`) is named by its form (`keys.<action>`). */
  key: string;
  group: SettingGroup;
  /** The keys of a family: the key is then its form, as the documentation names it. */
  pattern?: RegExp;
  schema: TSchema;
  /** Its value when none is set; none: the owner's own behaviour (the library's default, unset). */
  default?: unknown;
  description: string;
  /** Its value is never shown, nor changed but by its keeper program (`harness hub proxy on --stdin`). */
  secret?: true;
  /** The operator changes it by hand only (the panel, the client's own command): never from the agent. */
  byHand?: true;
  /** Never shown: neither the agent's tools nor the documentation name it; a setting of the configuration alone. */
  hidden?: true;
};

/** What a secret's value is shown as. */
export const SETTING_MASK = "****************";

const Str = (options: { minLength?: number; pattern?: string } = {}) => Type.String(options);
const Bool = () => Type.Boolean();
const Int = (minimum: number) => Type.Integer({ minimum });
const Strings = () => Type.Array(Type.String());
const Enum = (values: readonly (string | number)[]) => Type.Union(values.map((value) => Type.Literal(value)));
const Font = Type.Object({ family: Enum(["jetbrains-mono", "iosevka-term", "terminus", "system"]), size: Type.Number({ minimum: 1 }) }, { additionalProperties: false });
const LogLevel = Enum(["error", "warn", "info", "debug"]);
const ThinkingLevel = Enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const Network = Type.Object({ enabled: Bool(), listen: Str(), proxy: Bool(), url: Type.Optional(Str()) }, { additionalProperties: false });

/** The interface settings of every client (a client draws those it has). */
const CLIENT: readonly SettingEntry[] = [
  { key: "ui.theme", group: "client", schema: Str({ minLength: 1 }), default: "dark", description: "The theme: a built-in name or a file in ~/.harness/agent/themes/; `system` follows the terminal's colors" },
  { key: "ui.font.chat", group: "client", schema: Font, description: "The app's font of the chat: { family, size }" },
  { key: "ui.font.chrome", group: "client", schema: Font, description: "The app's font of its strip and panels: { family, size }" },
  { key: "ui.panes", group: "client", schema: Type.Object({ left: Type.Number({ minimum: 0 }) }, { additionalProperties: false }), description: "The app's strip width: { left } in pixels" },
  { key: "ui.notifications", group: "client", schema: Bool(), default: false, description: "The app's notifications when a session waits" },
  { key: "ui.codeBlockIndent", group: "client", schema: Str(), description: "The indent of code blocks in the transcript" },
  { key: "ui.outputPad", group: "client", schema: Enum([0, 1]), default: 1, description: "The padding of tool output: 0 or 1" },
  { key: "ui.images.show", group: "client", schema: Bool(), description: "Images in a terminal" },
  { key: "ui.images.widthCells", group: "client", schema: Int(1), description: "How wide images are in a terminal, in cells" },
  { key: "ui.mermaid", group: "client", schema: Enum(["off", "final", "streaming"]), default: "streaming", description: "Mermaid blocks: off (as code), final (drawn when the reply ends), streaming (drawn while it streams)" },
  { key: "ui.mermaid.images", group: "client", schema: Bool(), default: true, description: "Mermaid blocks as images in a terminal that shows them" },
  { key: "ui.mermaid.source", group: "client", schema: Bool(), default: false, description: "The code of a Mermaid block above its diagram" },
  { key: "ui.scrollOff.vertical", group: "client", schema: Int(0), default: 2, description: "Lines the chat field's cursor stays from its edges" },
  { key: "ui.scrollOff.horizontal", group: "client", schema: Int(0), default: 10, description: "Characters a single-line field's cursor stays from its edges" },
  { key: "ui.prefetch", group: "client", schema: Enum(["all", "tabs", "off"]), default: "all", description: "What the client loads ahead in the background: all, tabs, off" },
  { key: "mcp.withheldFrom", group: "client", schema: Type.Record(Type.String(), Strings()), description: "The MCP servers of this machine this client does not lend each other hub's sessions (every other one is lent): { <hub>: [servers] }" },
  { key: "keys./<command>", group: "client", pattern: /^keys\.\//, schema: Strings(), description: "A command's keys, each taken with ctrl and with alt (/cfg:keys)" },
  { key: "keys.<action>", group: "client", pattern: /^keys\.(?!\/)./, schema: Strings(), description: "A global action's own keys besides its default, each taken with ctrl and with alt (/cfg:keys)" },
  { key: "log.level", group: "client", schema: LogLevel, default: "info", description: "What the client's log writes from" },
  { key: "log.retentionDays", group: "client", schema: Int(1), default: 3, description: "Days the client's own copy of its log is kept" },
];

/** The hub's own (hub/settings.json). */
const HUB: readonly SettingEntry[] = [
  { key: "log.level", group: "hub", schema: LogLevel, default: "info", description: "What the hub's and its agents' log writes from" },
  { key: "log.retentionDays", group: "hub", schema: Int(1), default: 3, description: "Days the hub's log is kept" },
  { key: "attachments.retentionDays", group: "hub", schema: Int(1), default: 7, description: "Days after which a file handed to a session that no draft and no transcript names is removed" },
  { key: "commands.logRetentionDays", group: "hub", schema: Int(1), default: COMMAND_LOG_RETENTION_DAYS, description: "Days the logs of agents' commands and tasks are kept" },
  { key: "hub.keepAwake", group: "hub", schema: Bool(), default: true, description: "The machine kept from idle sleep while one of the hub's agents works" },
  { key: "agents.thinkingTitles", group: "hub", schema: Bool(), default: true, description: "Claude's thinking shown as titles in place of its summary, from each session's next request" },
  {
    key: "agents.lsp",
    group: "hub",
    schema: Bool(),
    default: false,
    description: "The agents' language servers: the lsp_* tools and the prompt's texts on them, from each session's next run; while off no language server starts",
  },
  {
    key: "hub.network",
    group: "hub",
    schema: Network,
    default: { enabled: false, listen: "127.0.0.1:8790", proxy: false },
    description: "The hub's network access: { enabled, listen, proxy, url }; a service's configuration overrides it",
  },
  {
    key: "agents.proxy",
    group: "hub",
    schema: Type.Object({}, { additionalProperties: true }),
    description: "The proxy the agents reach their model providers through, its credentials inside: the panel's PROXY, `harness hub proxy`",
    secret: true,
    byHand: true,
  },
];

/** The defaults of new sessions (hub/defaults.json). */
const DEFAULTS: readonly SettingEntry[] = [
  { key: "madness", group: "defaults", schema: Bool(), default: false, description: "Changes without gates in new sessions: the last choice of /madness", byHand: true },
  { key: "model", group: "defaults", schema: Str({ pattern: "/" }), description: "The model new sessions start with: a family's reference or an exact model, with its thinking level (provider/family[:level])" },
  { key: "modelLevels", group: "defaults", schema: Type.Record(Type.String({ pattern: "/" }), Str({ minLength: 1 })), description: "The thinking level each model is chosen at in the model lists, by provider/family or provider/id" },
  { key: "instructions", group: "defaults", schema: Str({ minLength: 1 }), default: "current-fable", description: "The instruction set new sessions take", hidden: true },
];

/** magic-context's, as harness sets it in its file (the key of harness_mc_set). */
const MAGIC_CONTEXT: readonly SettingEntry[] = [
  { key: "historian", group: "magic-context", schema: Str({ pattern: "/" }), description: "The model that compresses old history: a reference or an exact model (provider/model[:level])" },
];

/**
 * The library's settings (its `Settings` type) that harness uses. Not here, each for its reason:
 * `steeringMode`, `followUpMode` — harness holds them (store/pi-files.ts); `defaultProvider`,
 * `defaultModel` — new sessions take the defaults' `model`; `compaction`, `branchSummary` — the
 * library's compaction is off, magic-context keeps the context; `theme`, `quietStartup`, `tuiMode`,
 * `fullscreenExitOutput`, `fullscreenScrollbar`, `fullscreenCopyOnSelect`,
 * `fullscreenWheelScrollLines`, `editorPaddingX`, `outputPad`, `autocompleteMaxVisible`,
 * `showHardwareCursor`, `doubleEscapeAction`, `treeFilterMode`, `externalEditor`, `hideThinkingBlock`,
 * `terminal`, `markdown`, `collapseChangelog` — the library's terminal interface, which harness does
 * not run (a client's interface settings are `client`'s); `defaultProjectTrust` — harness has no
 * project trust; `sessionDir` — sessions are the hub's; `httpProxy` — the agents' way is the hub's
 * (`agents.proxy`); `sessionShareDestination` — no /share; `selfUpdateCommand`, `enableAnalytics` —
 * no library CLI for the user; `$schema`, `lastChangelogVersion`, `radiusIntroShown`,
 * `extensionChangelogVersions`, `trackingId`, `deviceId` — the library's own records, no settings.
 */
export const AGENT_SETTINGS_EXCLUDED = [
  "steeringMode",
  "followUpMode",
  "defaultProvider",
  "defaultModel",
  "compaction",
  "branchSummary",
  "theme",
  "quietStartup",
  "tuiMode",
  "fullscreenExitOutput",
  "fullscreenScrollbar",
  "fullscreenCopyOnSelect",
  "fullscreenWheelScrollLines",
  "editorPaddingX",
  "outputPad",
  "autocompleteMaxVisible",
  "showHardwareCursor",
  "doubleEscapeAction",
  "treeFilterMode",
  "externalEditor",
  "hideThinkingBlock",
  "terminal",
  "markdown",
  "collapseChangelog",
  "defaultProjectTrust",
  "sessionDir",
  "httpProxy",
  "sessionShareDestination",
  "selfUpdateCommand",
  "enableAnalytics",
  "$schema",
  "lastChangelogVersion",
  "radiusIntroShown",
  "extensionChangelogVersions",
  "trackingId",
  "deviceId",
] as const;

const Numbers = (keys: readonly string[]) => Type.Object(Object.fromEntries(keys.map((key) => [key, Type.Optional(Type.Number())])), { additionalProperties: false });
const Flags = (keys: readonly string[]) => Type.Object(Object.fromEntries(keys.map((key) => [key, Type.Optional(Bool())])), { additionalProperties: false });
const Package = Type.Union([
  Str(),
  Type.Object({
    source: Str(),
    autoload: Type.Optional(Bool()),
    extensions: Type.Optional(Strings()),
    skills: Type.Optional(Strings()),
    prompts: Type.Optional(Strings()),
    themes: Type.Optional(Strings()),
  }),
]);
const Timeout = Type.Union([Type.Number({ minimum: 0 }), Type.Literal("disabled")]);

const AGENTS: readonly SettingEntry[] = [
  { key: "defaultThinkingLevel", group: "agents", schema: ThinkingLevel, default: "medium", description: "Startup thinking level" },
  { key: "modelThinkingLevels", group: "agents", schema: Type.Record(Type.String(), ThinkingLevel), description: "Per-model startup thinking levels keyed by exact provider/modelId" },
  { key: "thinkingBudgets", group: "agents", schema: Numbers(["minimal", "low", "medium", "high"]), description: "Token budgets for the minimal, low, medium and high thinking levels" },
  { key: "enabledModels", group: "agents", schema: Strings(), description: "Model patterns of the favorites (the model list's space)" },
  { key: "notices", group: "agents", schema: Flags(["cacheMisses", "cacheWarming", "compactionCosts", "reasoningDrops"]), description: "Notices in the transcript: cacheMisses, cacheWarming, compactionCosts, reasoningDrops" },
  { key: "cacheWarming", group: "agents", schema: Enum(["off", "streaming", "idle"]), default: "idle", description: "Keep eligible provider prompt caches warm during runs (streaming) and up to 30 minutes between them (idle)" },
  { key: "defaultTools", group: "agents", schema: Strings(), description: "The library's tools enabled at startup; +name adds one, -name removes one" },
  { key: "codemode", group: "agents", schema: Type.Object({ mode: Type.Optional(Enum(["on", "only"])), inlineBudget: Type.Optional(Type.Number()) }, { additionalProperties: false }), description: "How codemode presents the tools: { mode: on | only, inlineBudget }" },
  { key: "transport", group: "agents", schema: Enum(["auto", "sse", "websocket", "websocket-cached"]), default: "auto", description: "Preferred transport for providers that support several" },
  { key: "httpIdleTimeoutMs", group: "agents", schema: Timeout, default: 300000, description: "HTTP header and body idle timeout in milliseconds; 0 or disabled turns it off" },
  { key: "websocketConnectTimeoutMs", group: "agents", schema: Timeout, default: 15000, description: "WebSocket connection timeout in milliseconds; 0 or disabled turns it off" },
  {
    key: "retry",
    group: "agents",
    schema: Type.Object(
      {
        enabled: Type.Optional(Bool()),
        maxRetries: Type.Optional(Type.Number()),
        baseDelayMs: Type.Optional(Type.Number()),
        maxAgentDelayMs: Type.Optional(Type.Number()),
        provider: Type.Optional(Numbers(["timeoutMs", "maxRetries", "maxRetryDelayMs"])),
      },
      { additionalProperties: false },
    ),
    description: "Automatic retry of transient failures: { enabled, maxRetries, baseDelayMs, maxAgentDelayMs, provider: { timeoutMs, maxRetries, maxRetryDelayMs } }",
  },
  { key: "images", group: "agents", schema: Flags(["autoResize", "blockImages"]), description: "Images sent to models: { autoResize (to 2000×2000 at most), blockImages }" },
  { key: "warnings", group: "agents", schema: Flags(["anthropicExtraUsage"]), description: "Warnings: { anthropicExtraUsage } when Anthropic subscription authentication may use paid extra usage" },
  { key: "shellPath", group: "agents", schema: Str(), description: "Custom shell executable path (a leading ~ allowed)" },
  { key: "shellCommandPrefix", group: "agents", schema: Str(), description: "Prefix prepended to every shell command" },
  { key: "npmCommand", group: "agents", schema: Strings(), description: "Command and arguments for npm package lookup and installation" },
  { key: "packages", group: "agents", schema: Type.Array(Package), default: [], description: "npm, git or local packages (/packages)" },
  { key: "extensions", group: "agents", schema: Strings(), default: [], description: "Extension files or directories" },
  { key: "skills", group: "agents", schema: Strings(), default: [], description: "Skill files or directories" },
  { key: "prompts", group: "agents", schema: Strings(), default: [], description: "Prompt-template files or directories" },
  { key: "themes", group: "agents", schema: Strings(), default: [], description: "Theme files or directories" },
  { key: "enableSkillCommands", group: "agents", schema: Bool(), default: true, description: "Skills as /skill:name commands" },
];

/** The agent's own session (never another's: that session's agent changes its own). */
const SESSION: readonly SettingEntry[] = [
  { key: "session.name", group: "session", schema: Str({ minLength: 1 }), description: "The name of this session, as the lane and the panel show it" },
];

export const SETTINGS_CATALOG: readonly SettingEntry[] = [...HUB, ...DEFAULTS, ...AGENTS, ...MAGIC_CONTEXT, ...CLIENT, ...SESSION];

/** A key of a group: its own entry, or the family it belongs to. */
export function settingEntry(group: SettingGroup, key: string): SettingEntry | undefined {
  return SETTINGS_CATALOG.find((entry) => entry.group === group && (entry.pattern !== undefined ? entry.pattern.test(key) : entry.key === key));
}

/** The groups that have a key. */
export function groupsOf(key: string): SettingGroup[] {
  return SETTING_GROUPS.filter((group) => settingEntry(group, key) !== undefined);
}

/** The entries of a group, in the catalog's order. */
export function groupSettings(group: SettingGroup): SettingEntry[] {
  return SETTINGS_CATALOG.filter((entry) => entry.group === group);
}

/** Why a value is not one of the setting's (undefined removes it: always one); undefined when it is. */
export function settingProblem(entry: SettingEntry, key: string, value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  } else if (Value.Check(entry.schema, value)) {
    return undefined;
  } else {
    const first = [...Value.Errors(entry.schema, value)][0];
    const where = first?.instancePath !== undefined && first.instancePath !== "" ? ` at ${first.instancePath}` : "";
    return `${key} (${entry.group}): ${first?.message ?? "not a value of it"}${where}`;
  }
}

/** A value as it may be shown: a secret's masked. */
export function shownSetting(entry: SettingEntry, value: unknown): unknown {
  if (entry.secret === true && value !== undefined) {
    return SETTING_MASK;
  } else {
    return value;
  }
}

/** The hub's keys `settings_set` changes: the hub's group but those with their own operation (hub_network_set, hub_provider_proxy_set). */
export function hubSettingKey(key: string): boolean {
  const entry = settingEntry("hub", key);
  return entry !== undefined && key !== "hub.network" && key !== "agents.proxy";
}

/** Claude's thinking titles: on until turned off. */
export function thinkingTitlesOn(settings: Record<string, unknown>): boolean {
  return settings["agents.thinkingTitles"] !== false;
}

/** Days the logs of agents' commands and tasks are kept (`commands.logRetentionDays`): a whole number from 1, else its default. */
export function commandLogRetentionDays(settings: Record<string, unknown>): number {
  const days = settings["commands.logRetentionDays"];
  return typeof days === "number" && Number.isInteger(days) && days >= 1 ? days : COMMAND_LOG_RETENTION_DAYS;
}

/** The agents' language servers (the `lsp_*` tools): off until turned on. */
export function lspOn(settings: Record<string, unknown>): boolean {
  return settings["agents.lsp"] === true;
}
