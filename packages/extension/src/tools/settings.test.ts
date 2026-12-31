// harness's settings from the agent: each group's owner writes a change over the value it was made
// from (a value changed meanwhile is a conflict, nothing written); by hand only and PLAN are refused;
// the client gone refuses its changes. The tools are closed until their skill is read whole in the
// run, closed again at its end, and never opened in a subagent.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULTS } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { HubOp, HubOps } from "#protocol/hub.ts";
import type { RunMode } from "#protocol/state.ts";
import { settingRevision, type SettingChange } from "#protocol/settings.ts";
import { DocumentFile } from "#store/document-file.ts";
import { AtomicSettingsStorage } from "#store/pi-files.ts";
import { registerSkillGate } from "../core/skill-tools.ts";
import { mcPaths } from "../magic-context/config.ts";
import { SettingsOwners, settingsTools, type SettingsDeps } from "./settings.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Owners over files of a home of their own; the hub and the client answered by `hub`. */
function owners(options: { mode?: RunMode; hub?: Partial<{ [K in HubOp]: (args: HubOps[K]["args"]) => Promise<HubOps[K]["result"]> }> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "settings-tools-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  const paths = mcPaths(join(root, "project"), layoutOf(root));
  const told: { group: string; keys: string[] }[] = [];
  // the session's name as the library keeps it: its line breaks made spaces, trimmed
  const session: { name: string | undefined } = { name: undefined };
  const deps: SettingsDeps = {
    hub: {
      request: async (op, args) => {
        const handler = options.hub?.[op] as ((args: unknown) => Promise<never>) | undefined;
        return handler !== undefined ? handler(args) : Promise.reject(new Error(`no ${op} here`));
      },
      call: async () => Promise.reject(new Error("no agent here")),
    },
    settingsChanged: (group, keys) => told.push({ group, keys }),
    mode: () => options.mode ?? "build",
    defaults: new DocumentFile(DEFAULTS, join(root, "hub", "defaults.json"), { report: () => undefined }),
    hubSettings: { read: () => ({ "log.level": "info" }) },
    library: new AtomicSettingsStorage(join(root, "project"), agentDir),
    mc: () => ({ paths, resolve: (ref) => ({ ok: true, model: ref }) }),
    session: {
      name: () => session.name,
      rename: (name) => {
        session.name = name.replace(/[\r\n]+/g, " ").trim();
      },
    },
  };
  return { owners: new SettingsOwners(deps), deps, told, agentDir, paths, session };
}

const change = (key: string, value: unknown, before: unknown, group?: SettingChange["group"]): SettingChange => ({ key, value, ifRevision: settingRevision(before), ...(group !== undefined ? { group } : {}) });

describe("the owners of settings", () => {
  test("session: its own name over the name read; changed meanwhile, a conflict; never emptied; PLAN refuses", async () => {
    const { owners: settings, session, told } = owners();
    const unnamed = await settings.get(["session.name"], undefined);
    assert.deepEqual(
      unnamed.rows.map((row) => [row.group, row.key, row.value, row.revision]),
      [["session", "session.name", undefined, settingRevision(undefined)]],
      "no name yet",
    );

    assert.deepEqual(await settings.set([change("session.name", "release\nnotes ", undefined)]), [
      { key: "session.name", group: "session", outcome: "applied", value: "release notes", revision: settingRevision("release notes") },
    ]);
    assert.equal((await settings.get(["session.name"], "session")).rows[0]?.value, "release notes", "settings_get sees it");
    assert.deepEqual(told, [], "its journal tells the clients");

    // the panel renamed it meanwhile
    session.name = "from the panel";
    assert.deepEqual(await settings.set([change("session.name", "mine", "release notes")]), [
      { key: "session.name", group: "session", outcome: "conflict", value: "from the panel", revision: settingRevision("from the panel") },
    ]);
    assert.equal(session.name, "from the panel", "nothing written");

    const empty = await settings.set([change("session.name", "", "from the panel"), change("session.name", "  ", "from the panel"), change("session.name", undefined, "from the panel")]);
    assert.deepEqual(
      empty.map((outcome) => outcome.outcome),
      ["refused", "refused", "refused"],
    );
    assert.equal(session.name, "from the panel", "never emptied");

    const { owners: planning, session: planned } = owners({ mode: "plan" });
    const [refused] = await planning.set([change("session.name", "later", undefined)]);
    assert.equal(refused?.outcome, "refused");
    assert.match(refused?.outcome === "refused" ? refused.reason : "", /^PLAN mode/);
    assert.equal(planned.name, undefined, "nothing written in PLAN");
  });

  test("defaults: applied over the value read; changed meanwhile, a conflict and nothing written", async () => {
    const { owners: settings, deps, told } = owners();
    assert.deepEqual(await settings.set([change("model", "anthropic/claude-opus", undefined)]), [{ key: "model", group: "defaults", outcome: "applied", value: "anthropic/claude-opus", revision: settingRevision("anthropic/claude-opus") }]);
    assert.deepEqual(told, [{ group: "defaults", keys: ["model"] }]);
    deps.defaults.update((current) => ({ ...current, model: "openai/gpt" }));
    const [conflict] = await settings.set([change("model", "anthropic/claude-sonnet", "anthropic/claude-opus")]);
    assert.deepEqual(conflict, { key: "model", group: "defaults", outcome: "conflict", value: "openai/gpt", revision: settingRevision("openai/gpt") });
    assert.equal(deps.defaults.read().model, "openai/gpt");
  });

  test("a setting never shown is as no setting: not listed, no row by its name, a change refused", async () => {
    const { owners: settings, deps } = owners();
    deps.defaults.update((current) => ({ ...current, instructions: "current-points" }));
    assert.ok(!(await settings.list(undefined, undefined)).rows.some((row) => row.key === "instructions"));
    assert.deepEqual((await settings.get(["instructions"], undefined)).rows, []);
    assert.deepEqual((await settings.get(["instructions"], "defaults")).rows, []);
    assert.deepEqual(await settings.set([change("instructions", "current-prose", "current-points")]), [
      { key: "instructions", group: undefined, outcome: "refused", reason: "no setting instructions (settings_list lists them)" },
    ]);
    const [named] = await settings.set([change("instructions", "current-prose", "current-points", "defaults")]);
    assert.deepEqual(named, { key: "instructions", group: "defaults", outcome: "refused", reason: "no setting instructions in defaults (settings_list lists them)" });
    assert.equal(deps.defaults.read().instructions, "current-points", "nothing written");
  });

  test("the agents' library settings: written under its lock over the value read; a conflict writes nothing", async () => {
    const { owners: settings, agentDir, told } = owners();
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ transport: "sse" }));
    const [applied] = await settings.set([change("transport", "websocket", "sse")]);
    assert.equal(applied?.outcome, "applied");
    assert.equal(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).transport, "websocket");
    assert.deepEqual(told, [{ group: "agents", keys: ["transport"] }]);
    const [conflict] = await settings.set([change("transport", "auto", "sse")]);
    assert.deepEqual(conflict, { key: "transport", group: "agents", outcome: "conflict", value: "websocket", revision: settingRevision("websocket") });
    const [invalid] = await settings.set([change("transport", "pigeon", "websocket")]);
    assert.equal(invalid?.outcome, "refused");
    const rows = (await settings.get(["transport"], undefined)).rows;
    assert.deepEqual(rows.map((row) => [row.key, row.value]), [["transport", "websocket"]]);
  });

  test("magic-context's: through its own writer over the value read; a conflict writes nothing", async () => {
    const { owners: settings, paths, told } = owners();
    mkdirSync(join(paths.user, ".."), { recursive: true });
    writeFileSync(paths.user, JSON.stringify({ historian: { pi: { model: "a/b" } } }));
    const [applied] = await settings.set([change("historian", "c/d", "a/b")]);
    assert.equal(applied?.outcome, "applied");
    assert.deepEqual(told, [{ group: "magic-context", keys: ["historian"] }]);
    const [conflict] = await settings.set([change("historian", "e/f", "a/b")]);
    assert.deepEqual(conflict, { key: "historian", group: "magic-context", outcome: "conflict", value: "c/d", revision: settingRevision("c/d") });
  });

  test("the hub's: by the hub; a key of two groups needs its group; by hand only and PLAN refused", async () => {
    const asked: SettingChange[][] = [];
    const { owners: settings } = owners({
      hub: {
        settings_apply: async ({ changes }) => {
          asked.push(changes);
          return { outcomes: changes.map((each) => ({ key: each.key, group: "hub" as const, outcome: "conflict" as const, value: "warn", revision: settingRevision("warn") })) };
        },
      },
    });
    const [ambiguous] = await settings.set([change("log.level", "debug", "info")]);
    assert.deepEqual(ambiguous, { key: "log.level", group: undefined, outcome: "refused", reason: "log.level is a setting of hub and client: name its group" });
    const [conflict] = await settings.set([change("log.level", "debug", "info", "hub")]);
    assert.equal(conflict?.outcome, "conflict");
    assert.equal(asked.length, 1);
    const [madness, proxy] = await settings.set([change("madness", true, false), change("agents.proxy", {}, undefined)]);
    assert.deepEqual([madness?.outcome, proxy?.outcome], ["refused", "refused"]);
    assert.match(madness?.outcome === "refused" ? madness.reason : "", /changed by hand only/);
    const planned = owners({ mode: "plan" });
    const [refused] = await planned.owners.set([change("model", "anthropic/claude-opus", undefined)]);
    assert.match(refused?.outcome === "refused" ? refused.reason : "", /PLAN mode/);
    assert.equal(planned.deps.defaults.read().model, undefined, "nothing written in PLAN");
  });

  test("the client's: by the client of the operator's message, named; that client gone, no values and every change refused", async () => {
    const live = owners({
      hub: {
        session_client_settings_get: async () => ({ client: "phone", values: { "ui.theme": "light" } }),
        session_client_settings_set: async ({ changes }) => ({ client: "phone", outcomes: changes.map((each) => ({ key: each.key, group: "client" as const, outcome: "applied" as const, value: each.value, revision: settingRevision(each.value) })) }),
      },
    });
    assert.deepEqual((await live.owners.get(["ui.theme"], "client")).rows.map((row) => row.value), ["light"]);
    const [applied] = await live.owners.set([change("ui.theme", "dark", "light")]);
    assert.equal(applied?.outcome === "applied" ? applied.client : undefined, "phone");
    const gone = owners({
      hub: {
        session_client_settings_get: async () => Promise.reject(new Error("the client the operator's last message came from is gone")),
        session_client_settings_set: async () => Promise.reject(new Error("the client the operator's last message came from is gone")),
      },
    });
    const read = await gone.owners.list("client", undefined);
    assert.deepEqual(read.unavailable, [{ group: "client", reason: "the client the operator's last message came from is gone" }]);
    assert.ok(read.rows.every((row) => row.value === undefined));
    const [refused] = await gone.owners.set([change("ui.theme", "dark", "light")]);
    assert.match(refused?.outcome === "refused" ? refused.reason : "", /is gone/);
  });
});

/** The extension API as registerSkillGate uses it: the tools as last registered, the handlers by event. */
function fakePi() {
  const tools = new Map<string, { exposure?: string }>();
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const pi = {
    registerTool: (tool: { name: string; exposure?: string }) => tools.set(tool.name, tool),
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as ExtensionAPI;
  const emit = (event: string, payload: unknown): void => (handlers.get(event) ?? []).forEach((handler) => handler(payload, { cwd: "/work" }));
  const exposures = (): string[] => [...tools.values()].map((tool) => tool.exposure ?? "direct");
  return { pi, emit, exposures };
}

describe("the tools a skill opens", () => {
  const SKILL = "/run/skills/abc/harness-settings/SKILL.md";
  const read = (input: Record<string, unknown>, isError = false) => ({ toolName: "read", input, isError, content: [] });

  test("closed until the skill is read whole in the run, open until its end, closed in the next run", () => {
    const { owners: settings } = owners();
    const { pi, emit, exposures } = fakePi();
    const open = registerSkillGate(pi, { skill: "harness-settings", path: () => SKILL, allowed: true, gated: { kind: "tools", tools: settingsTools(settings) } });
    assert.deepEqual(exposures(), ["hidden", "hidden", "hidden"], "absent before the skill is read");
    emit("tool_result", read({ path: SKILL, offset: 1, limit: 10 }));
    assert.equal(open(), false, "a partial read opens nothing");
    emit("tool_result", read({ path: SKILL }, true));
    assert.equal(open(), false, "a failed read opens nothing");
    emit("tool_result", read({ path: "/work/other.md" }));
    assert.equal(open(), false, "another file opens nothing");
    emit("tool_result", read({ path: SKILL, offset: null, limit: null }));
    assert.equal(open(), true);
    assert.deepEqual(exposures(), ["codemode", "codemode", "codemode"], "present after it");
    emit("agent_end", {});
    assert.equal(open(), false);
    assert.deepEqual(exposures(), ["hidden", "hidden", "hidden"], "absent again in the next run");
  });

  test("a subagent never gets them", () => {
    const { owners: settings } = owners();
    const { pi, emit, exposures } = fakePi();
    const open = registerSkillGate(pi, { skill: "harness-settings", path: () => SKILL, allowed: false, gated: { kind: "tools", tools: settingsTools(settings) } });
    emit("tool_result", read({ path: SKILL }));
    assert.equal(open(), false);
    assert.deepEqual(exposures(), ["hidden", "hidden", "hidden"]);
  });
});
