// Every document harness keeps, by kind: its current format's schema and its migrations
// (document.ts). One declaration per document; a format changes here only, with its migration and a
// fixture of it (tests/fixtures/documents/<kind>/v<N>.json). The files they live in:
// docs/operations/data.md.

import { Type } from "typebox";
import { withToken } from "../provider-gate.ts";
import { ADOPT, defineDocument, type DocumentDef } from "./document.ts";

const Obj = Type.Object;
const Opt = Type.Optional;
const Str = Type.String;
const Num = Type.Number;
const Bool = Type.Boolean;
const Unknown = Type.Unknown;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A store's layout: the number of the last of its steps applied (protocol/layouts/); 0, none yet. */
const LayoutRecord = Obj({ layout: Type.Integer({ minimum: 0 }) });

const layoutOfFormat0 = (previous: Record<string, unknown>): Record<string, unknown> => ({ layout: typeof previous.layout === "number" ? previous.layout : 0 });

/**
 * ~/.harness/home.json: the hub's store's layout, its steps' (protocol/layouts/hub.ts, applied by
 * store/home.ts); 0, the layout before it was counted.
 */
export const HOME = defineDocument({
  kind: "home",
  version: 1,
  schema: LayoutRecord,
  migrations: { 1: layoutOfFormat0 },
  initial: () => ({ layout: 0 }),
});

/**
 * A client's store's layout, its steps' (protocol/layouts/client.ts, web.ts, app.ts): a TUI's
 * ~/.harness/client/layout.json, the phone app's layout.json among its documents, a browser's
 * localStorage `harness.layout`; 0, none of its steps applied yet.
 */
export const STORE_LAYOUT = defineDocument({
  kind: "store-layout",
  version: 1,
  schema: LayoutRecord,
  migrations: { 1: layoutOfFormat0 },
  initial: () => ({ layout: 0 }),
});

/**
 * hub/settings.json: the hub's own settings, flat dotted keys ("log.level"). Format 2: the providers'
 * proxy (`agents.proxy`) is one address — an earlier harness's themakers token beside it joins it as
 * its user — and `secret` marks an address whose credentials are in harness's store of secrets
 * (`harness:proxy.env`; the hub moves them there once the store has this machine's key).
 */
export const HUB_SETTINGS = defineDocument({
  kind: "hub-settings",
  version: 2,
  schema: Type.Record(Str(), Unknown()),
  migrations: {
    1: ADOPT,
    2: (previous) => {
      const proxy = record(previous["agents.proxy"]);
      const { token, ...rest } = proxy;
      if (previous["agents.proxy"] === undefined || typeof token !== "string" || token === "") {
        return previous;
      } else if (typeof rest.url === "string" && rest.url !== "") {
        return { ...previous, "agents.proxy": { ...rest, url: withToken(rest.url, token) } };
      } else {
        return { ...previous, "agents.proxy": rest }; // a token without its address says nothing
      }
    },
  },
  initial: () => ({}),
});

const WorkspaceTab = Obj({
  kind: Type.Literal("session"),
  sessionId: Str(),
  sessionFile: Str(),
  cwd: Str(),
  seen: Opt(Num()),
  draft: Opt(Obj({ text: Str(), at: Num() })),
});

const WorkspaceSeparator = Obj({ kind: Type.Literal("separator"), id: Str(), name: Opt(Str({ minLength: 1 })) });

/**
 * hub/workspace.json: the open tabs and the separators between their blocks, in order; drafts and
 * what was seen, with its revision. Format 2: entries — tabs and separators — in place of tabs.
 * Format 3: a separator may carry a name (a named one is kept).
 */
export const WORKSPACE = defineDocument({
  kind: "workspace",
  version: 3,
  schema: Obj({ revision: Num(), entries: Type.Array(Type.Union([WorkspaceTab, WorkspaceSeparator])) }),
  // the formats before versions: a tab without its session was skipped, a missing revision was 0
  migrations: {
    1: (previous) => ({
      revision: typeof previous.revision === "number" ? previous.revision : 0,
      tabs: Array.isArray(previous.tabs) ? previous.tabs.filter((tab) => typeof record(tab).sessionId === "string") : [],
    }),
    // every tab a session's entry, in its order; no separators
    2: ({ tabs, ...rest }) => ({ ...rest, entries: Array.isArray(tabs) ? tabs.map((tab) => ({ kind: "session", ...record(tab) })) : [] }),
    // no separator had a name
    3: ADOPT,
  },
  initial: () => ({ revision: 0, entries: [] }),
});

/** hub/devices.json: the paired devices, by name, with their tokens' hashes. */
export const DEVICES = defineDocument({
  kind: "devices",
  version: 1,
  schema: Obj({ devices: Type.Array(Obj({ name: Str(), tokenHash: Str(), created: Num(), lastSeen: Opt(Num()), address: Opt(Str()) })) }),
  migrations: { 1: ADOPT },
  initial: () => ({ devices: [] }),
  wrap: (raw) => ({ devices: raw }),
});

/** hub/pairings.json: the pairing codes made (their hashes) until they expire. */
export const PAIRINGS = defineDocument({
  kind: "pairings",
  version: 1,
  schema: Obj({ pairings: Type.Array(Obj({ id: Str(), codeHash: Str(), expires: Num(), name: Opt(Str()), used: Opt(Str()) })) }),
  migrations: { 1: ADOPT },
  initial: () => ({ pairings: [] }),
  wrap: (raw) => ({ pairings: raw }),
});

/**
 * hub/schedules.json: the sessions' timers that have not ended (their agents tell them:
 * harness_timers), by session, its file, the task and when it ends (epoch ms): at that time the hub
 * starts the session's agent when none runs (hub/src/schedules.ts).
 */
export const SCHEDULES = defineDocument({
  kind: "schedules",
  version: 1,
  schema: Obj({ timers: Type.Array(Obj({ session: Str(), file: Str(), taskId: Str(), at: Num() })) }),
  // no harness wrote it before its format 1: a file without a version holds none
  migrations: { 1: () => ({ timers: [] }) },
  initial: () => ({ timers: [] }),
});

/**
 * hub/defaults.json: what new sessions start with, and the level each model list set a model to.
 * Format 2: no variant (SIMPLE is gone; every session is PLAN/BUILD per message). Format 3: the
 * instruction set new sessions take (none: the default one).
 */
export const DEFAULTS = defineDocument({
  kind: "defaults",
  version: 3,
  schema: Obj({
    madness: Bool(),
    instructions: Opt(Type.String({ minLength: 1 })),
    model: Opt(Type.String({ pattern: "/" })),
    modelLevels: Opt(Type.Record(Type.String({ pattern: "/" }), Type.String({ minLength: 1 }), { additionalProperties: false })),
  }),
  // the formats before versions: a missing variant or madness was the built-in one; keys of still
  // earlier harnesses (foreground, implementer) were not read and go
  migrations: {
    1: ({ variant = "advanced", madness = false, model, modelLevels }) => ({ variant, madness, ...(model !== undefined ? { model } : {}), ...(modelLevels !== undefined ? { modelLevels } : {}) }),
    2: ({ variant: _variant, ...rest }) => rest,
    3: ADOPT,
  },
  initial: () => ({ madness: false }),
});

const RefRecord = Obj({ ref: Str(), resolved: Str(), thinking: Opt(Str()) });

/**
 * hub/model-refs.json: the reference behind magic-context's historian's model (its file holds the
 * exact model). Format 2: the dreamer's goes (harness's magic-context runs without a dreamer).
 */
export const MODEL_REFS = defineDocument({
  kind: "model-refs",
  version: 2,
  schema: Obj({ historian: Opt(RefRecord) }),
  migrations: { 1: ADOPT, 2: ({ dreamer: _dreamer, ...rest }) => rest },
  initial: () => ({}),
});

const NetworkSettings = Obj({ enabled: Bool(), listen: Str(), proxy: Bool(), url: Opt(Str()) });

/**
 * hub/config.json or a service's --config: written by the operator or a system (the NixOS module):
 * read, never rewritten. Format 2: the providers' proxy is one secret address (`providerProxy.file`
 * or the hub's HARNESS_PROVIDER_PROXY); format 1's `url` and `tokenFile` cannot become it without
 * reading the secret, so such a configuration is refused, saying what to write instead. Format 3:
 * the system's proxy is declared, and off unless `enabled` (the operator switches it in the panel's HUB tab); a
 * format 2 one was always in use, so it reads as enabled. Format 4: `secrets.root`, where the user's
 * store of secrets is (an absolute path or `~/…`; ~/.harness when none).
 */
export const HUB_CONFIG = defineDocument({
  kind: "hub-config",
  version: 4,
  schema: Obj({
    secrets: Opt(Obj({ root: Opt(Type.String({ pattern: "^(/|~/)" })) })),
    network: Opt(Type.Partial(NetworkSettings)),
    route: Opt(Str()),
    idleMarker: Opt(Str()),
    server: Opt(Bool()),
    providerProxy: Opt(Obj({ file: Opt(Str()), enabled: Opt(Bool()), direct: Opt(Type.Array(Str())) })),
  }),
  migrations: {
    1: ADOPT,
    2: (previous) => {
      const proxy = previous.providerProxy as Record<string, unknown> | undefined;
      if (proxy !== undefined && (proxy.url !== undefined || proxy.tokenFile !== undefined)) {
        throw new Error(
          'providerProxy { url, tokenFile } is gone: the proxy is one address with its credentials inside (themakers-proxy+https://<token>@<deployment>), given as providerProxy { "file": <a dotenv file with HARNESS_PROVIDER_PROXY=<address>> } or in the hub\'s HARNESS_PROVIDER_PROXY (docs/operations/proxy.md)',
        );
      } else {
        return previous;
      }
    },
    3: (previous) => {
      const proxy = previous.providerProxy as Record<string, unknown> | undefined;
      return proxy !== undefined ? { ...previous, providerProxy: { ...proxy, enabled: true } } : previous;
    },
    4: ADOPT,
  },
  initial: () => ({}),
});

/** A router's --config: written by the machine's system (the Fly image): read, never rewritten. */
export const ROUTER_CONFIG = defineDocument({
  kind: "router-config",
  version: 1,
  schema: Obj({
    listen: Str(),
    proxy: Bool(),
    routes: Type.Record(Str(), Str()),
    sleep: Opt(Obj({ minutes: Num(), markers: Type.Record(Str(), Str()) })),
  }),
  migrations: { 1: ADOPT },
  initial: () => ({ listen: "", proxy: false, routes: {} }),
});

/**
 * A client's interface settings (`settings` of its store): flat dotted keys ("ui.theme"). Format 2:
 * an action's own keys (`keys.<action>`) are a list, kept beside its default; format 1 held one key
 * in the default's place, which becomes the list's one. Format 3: the strip's keyboard focus
 * (`strip.tabs`) is gone, and its own keys with it. Format 4: what the client lends each hub is
 * kept as what it withholds (`mcp.withheldFrom`, so a new server is lent at once); `mcp.offerTo`, the
 * servers allowed, whose default was the browser alone, becomes the browser withheld where it was not
 * allowed. Format 5: the transcript's cache of blocks (`ui.transcript.cacheBlocks`) is gone: the
 * model's window bounds what the view holds.
 */
export const CLIENT_SETTINGS = defineDocument({
  kind: "client-settings",
  version: 5,
  schema: Type.Record(Str(), Unknown()),
  migrations: {
    1: ADOPT,
    2: (previous) => Object.fromEntries(Object.entries(previous).map(([key, value]) => [key, key.startsWith("keys.") && typeof value === "string" ? [value] : value])),
    3: (previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== "keys.strip.tabs")),
    4: (previous) => {
      const { "mcp.offerTo": offerTo, ...rest } = previous;
      if (typeof offerTo !== "object" || offerTo === null) {
        return rest; // nothing set: every server is lent
      } else {
        const withheld = Object.entries(offerTo as Record<string, unknown>).flatMap(([hub, servers]) => (Array.isArray(servers) && !servers.includes("browser") ? [[hub, ["browser"]]] : []));
        return withheld.length > 0 ? { ...rest, "mcp.withheldFrom": Object.fromEntries(withheld) } : rest;
      }
    },
    5: (previous) => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== "ui.transcript.cacheBlocks")),
  },
  initial: () => ({}),
});

const ScrollAnchor = Type.Union([Type.Literal("follow"), Obj({ key: Str(), offset: Num() })]);
const TabView = Obj({ scroll: ScrollAnchor, expanded: Bool(), open: Opt(Type.Array(Str())), selected: Str(), terminal: Opt(Bool()) });

/**
 * A window's view (`window` of its client's store): per tab where it was scrolled and what it
 * showed, the active tab, the hub chosen. Formats 0 and 1 were views of earlier windows: a view, not
 * data — they start anew.
 */
export const WINDOW = defineDocument({
  kind: "window",
  version: 2,
  schema: Obj({ tabs: Type.Record(Str(), TabView), active: Opt(Obj({ hub: Str(), sessionId: Str() })), hub: Opt(Str()) }),
  migrations: { 1: () => ({ tabs: {} }), 2: () => ({ tabs: {} }) },
  initial: () => ({ tabs: {} }),
});

const Remote = Type.Union([Obj({ name: Str(), url: Str(), token: Str() }), Obj({ name: Str(), ssh: Str(), command: Opt(Str()) })]);

/** A client's other hubs (`remotes` of its store): over the network with its token there, or over SSH (a TUI's). */
export const REMOTES = defineDocument({
  kind: "remotes",
  version: 1,
  schema: Obj({ remotes: Type.Array(Remote) }),
  migrations: { 1: ADOPT },
  initial: () => ({ remotes: [] }),
  wrap: (raw) => ({ remotes: raw }),
});

/** Every document, by kind: the tests check each against its fixtures, `harness doctor` checks the files. */
const PhaseState = Obj({
  state: Type.Union([Type.Literal("running"), Type.Literal("done"), Type.Literal("failed")]),
  at: Num(),
  reason: Opt(Str()),
  progress: Opt(Obj({ done: Num(), total: Num() })),
});

/**
 * update/state.json: an update of harness in its configuration, as `harness update` runs it
 * (protocol/update-run.ts). Format 2: `outcome` "current", a bump that found the revision that runs.
 */
export const UPDATE_RUN = defineDocument({
  kind: "update-run",
  version: 2,
  schema: Obj({
    running: Opt(Obj({ pid: Num(), what: Str() })),
    phases: Obj({ bump: Opt(PhaseState), build: Opt(PhaseState), switch: Opt(PhaseState) }),
    from: Opt(Str()),
    to: Opt(Str()),
    built: Opt(Str()),
    savedLock: Opt(Str()),
    rollbackTo: Opt(Str()),
    outcome: Opt(Type.Literal("current")),
  }),
  // format 1 has no outcome: its run as it was
  migrations: { 1: () => ({ phases: {} }), 2: ADOPT },
  initial: () => ({ phases: {} }),
});

const Texts = Type.Record(Str(), Str());

/** One tool's texts: what the model is told of it, its schemas' descriptions by path (core/schema-texts.ts). */
const ToolTexts = Obj(
  {
    description: Opt(Str()),
    snippet: Opt(Str()),
    guidelines: Opt(Type.Array(Str())),
    parameters: Opt(Texts),
    output: Opt(Texts),
  },
  { additionalProperties: false },
);

/**
 * A whole instruction set, joined from its form and the shared texts (INSTRUCTIONS_FORM,
 * INSTRUCTIONS_SHARED): every text harness gives the model — the system prompt, its own tools'
 * descriptions, their codemode namespaces', the MCP servers' descriptions, the bundled skills' files.
 * Shipped with the bundle, read only (core/instruction-sets.ts); a set's one file of the git history
 * before the forms decodes as one too (the instructions' report).
 */
export const INSTRUCTIONS = defineDocument({
  kind: "instructions",
  version: 1,
  schema: Obj(
    {
      prompt: Obj(
        {
          preamble: Str(),
          sections: Texts,
          guidelines: Texts,
          skill_guidelines: Texts,
          lent_server: Str(),
        },
        // any other: a text only referenced by its key (`{{prompt.<name>}}`, core/instruction-sets.ts)
        { additionalProperties: Str() },
      ),
      tools: Type.Record(Str(), ToolTexts),
      schemas: Type.Record(Str(), Texts),
      namespaces: Type.Record(Str(), Obj({ description: Str(), instructions: Str() }, { additionalProperties: false })),
      mcp_servers: Texts,
      // a bundled MCP server's own tools, by server and tool (a set of the git history before them lacks it)
      mcp_tools: Opt(Type.Record(Str(), Type.Record(Str(), Obj({ description: Str(), parameters: Opt(Texts) }, { additionalProperties: false })))),
      skills: Type.Record(Str(), Texts),
    },
    { additionalProperties: false },
  ),
  migrations: { 1: ADOPT },
  initial: () => ({ prompt: { preamble: "", sections: {}, guidelines: {}, skill_guidelines: {}, lent_server: "" }, tools: {}, schemas: {}, namespaces: {}, mcp_servers: {}, skills: {} }),
});

/**
 * packages/extension/src/instructions/instructions-current-<form>.yaml: what a current set tells in its
 * own form — the preamble, the prompt's sections but ground_rules and its referenced texts. Joined with INSTRUCTIONS_SHARED
 * it is the set (core/instruction-sets.ts), an INSTRUCTIONS value. Shipped with the bundle, read only.
 */
export const INSTRUCTIONS_FORM = defineDocument({
  kind: "instructions-form",
  version: 1,
  // a text of `prompt` but the preamble and the sections: only referenced by its key (`{{prompt.<name>}}`)
  schema: Obj({ prompt: Obj({ preamble: Str(), sections: Texts }, { additionalProperties: Str() }) }, { additionalProperties: false }),
  migrations: { 1: ADOPT },
  initial: () => ({ prompt: { preamble: "", sections: {} } }),
});

/**
 * packages/extension/src/instructions/shared.yaml: the texts every current set shares — all but each
 * form's (INSTRUCTIONS_FORM). Shipped with the bundle, read only.
 */
export const INSTRUCTIONS_SHARED = defineDocument({
  kind: "instructions-shared",
  version: 1,
  schema: Obj(
    {
      // a text of `prompt` but those named: only referenced by its key (`{{prompt.<name>}}`)
      prompt: Obj({ sections: Texts, guidelines: Texts, skill_guidelines: Texts, lent_server: Str() }, { additionalProperties: Str() }),
      tools: Type.Record(Str(), ToolTexts),
      schemas: Type.Record(Str(), Texts),
      namespaces: Type.Record(Str(), Obj({ description: Str(), instructions: Str() }, { additionalProperties: false })),
      mcp_servers: Texts,
      mcp_tools: Type.Record(Str(), Type.Record(Str(), Obj({ description: Str(), parameters: Opt(Texts) }, { additionalProperties: false }))),
      skills: Type.Record(Str(), Texts),
    },
    { additionalProperties: false },
  ),
  migrations: { 1: ADOPT },
  initial: () => ({ prompt: { sections: {}, guidelines: {}, skill_guidelines: {}, lent_server: "" }, tools: {}, schemas: {}, namespaces: {}, mcp_servers: {}, mcp_tools: {}, skills: {} }),
});

export const DOCUMENTS: readonly DocumentDef[] = [HOME, STORE_LAYOUT, HUB_SETTINGS, WORKSPACE, DEVICES, PAIRINGS, SCHEDULES, DEFAULTS, MODEL_REFS, HUB_CONFIG, ROUTER_CONFIG, CLIENT_SETTINGS, WINDOW, REMOTES, UPDATE_RUN, INSTRUCTIONS, INSTRUCTIONS_FORM, INSTRUCTIONS_SHARED];
