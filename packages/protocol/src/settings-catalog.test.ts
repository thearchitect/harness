// The catalog of settings: what it accepts, what it masks, what is by hand only or never shown; that
// it lists what docs/operations/settings.md lists (but what is never shown), with the same defaults; that its agents' group covers the
// library's settings but the exclusions it names (a key new after an update of the library fails here).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { appPath } from "./app-root.ts";
import { AGENT_SETTINGS_EXCLUDED, SETTING_MASK, SETTINGS_CATALOG, groupSettings, groupsOf, hubSettingKey, settingEntry, settingProblem, shownSetting, type SettingGroup } from "./settings-catalog.ts";

/** The library's Settings type (its manager's; the package exports no name of it). */
type Settings = ReturnType<SettingsManager["getSettings"]>;

/** Every key of the library's Settings type: a key it gains fails the type check here first. */
const LIBRARY_KEYS: Record<keyof Settings, true> = {
  $schema: true,
  lastChangelogVersion: true,
  radiusIntroShown: true,
  extensionChangelogVersions: true,
  defaultProvider: true,
  defaultModel: true,
  defaultThinkingLevel: true,
  modelThinkingLevels: true,
  transport: true,
  sessionShareDestination: true,
  steeringMode: true,
  followUpMode: true,
  theme: true,
  compaction: true,
  branchSummary: true,
  retry: true,
  hideThinkingBlock: true,
  externalEditor: true,
  shellPath: true,
  quietStartup: true,
  defaultProjectTrust: true,
  shellCommandPrefix: true,
  npmCommand: true,
  selfUpdateCommand: true,
  collapseChangelog: true,
  enableAnalytics: true,
  trackingId: true,
  packages: true,
  extensions: true,
  deviceId: true,
  skills: true,
  prompts: true,
  themes: true,
  enableSkillCommands: true,
  terminal: true,
  images: true,
  enabledModels: true,
  defaultTools: true,
  doubleEscapeAction: true,
  treeFilterMode: true,
  thinkingBudgets: true,
  editorPaddingX: true,
  outputPad: true,
  autocompleteMaxVisible: true,
  showHardwareCursor: true,
  markdown: true,
  warnings: true,
  notices: true,
  codemode: true,
  sessionDir: true,
  httpProxy: true,
  httpIdleTimeoutMs: true,
  cacheWarming: true,
  websocketConnectTimeoutMs: true,
  tuiMode: true,
  fullscreenExitOutput: true,
  fullscreenScrollbar: true,
  fullscreenCopyOnSelect: true,
  fullscreenWheelScrollLines: true,
};

/** A default as the documentation's tables write it. */
function documented(value: unknown): string {
  return value === undefined ? "—" : typeof value === "string" ? `\`${value}\`` : `\`${JSON.stringify(value)}\``;
}

/** The documentation's tables of settings, by the group each heading names: key → default. */
function documentedSettings(): Map<SettingGroup, Map<string, string>> {
  const headings: Record<string, SettingGroup> = {
    "## Interface settings": "client",
    "## The hub's settings": "hub",
    "## Defaults of new sessions": "defaults",
    "## The agents' settings": "agents",
    "## magic-context's settings": "magic-context",
    "## The session": "session",
  };
  const tables = new Map<SettingGroup, Map<string, string>>();
  let group: SettingGroup | undefined;
  for (const line of readFileSync(appPath("docs/operations/settings.md"), "utf8").split("\n")) {
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
    if (line.startsWith("## ")) {
      group = headings[line.trim()];
    } else if (group !== undefined && line.startsWith("| `") && cells.length >= 4) {
      const table = tables.get(group) ?? new Map<string, string>();
      tables.set(group, table);
      for (const key of [...(cells[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "")) {
        table.set(key, cells[2] ?? "");
      }
    } else {
      // prose, or a table's head
    }
  }
  return tables;
}

describe("the settings catalog", () => {
  test("a value is checked by its setting's schema; a family takes its keys", () => {
    const level = settingEntry("hub", "log.level") ?? assert.fail("hub log.level");
    assert.equal(settingProblem(level, "log.level", "debug"), undefined);
    assert.equal(settingProblem(level, "log.level", undefined), undefined, "removing one is always a value");
    assert.match(settingProblem(level, "log.level", "loud") ?? "", /log\.level \(hub\)/);
    const keys = settingEntry("client", "keys./skill:web-research") ?? assert.fail("the commands' keys");
    assert.equal(keys.key, "keys./<command>");
    assert.equal(settingEntry("client", "keys.tabs.new")?.key, "keys.<action>");
    assert.match(settingProblem(keys, "keys./skill:web-research", "w") ?? "", /client/);
    assert.equal(settingEntry("hub", "ui.theme"), undefined);
    assert.deepEqual(groupsOf("log.level"), ["hub", "client"]);
  });

  test("a secret is masked and changed by hand only; madness is by hand only; the instruction set never shown", () => {
    const proxy = settingEntry("hub", "agents.proxy") ?? assert.fail("agents.proxy");
    assert.equal(shownSetting(proxy, { url: "socks5://user:pass@host:1080" }), SETTING_MASK);
    assert.equal(shownSetting(proxy, undefined), undefined);
    for (const entry of SETTINGS_CATALOG.filter((each) => each.secret === true)) {
      assert.equal(entry.byHand, true, `${entry.key}: a secret is by hand only`);
    }
    assert.equal(settingEntry("defaults", "madness")?.byHand, true);
    assert.equal(settingEntry("hub", "hub.network")?.byHand, undefined, "the agent may change the network access");
    assert.equal(settingEntry("defaults", "instructions")?.hidden, true, "the instruction set: the configuration's alone");
    assert.equal(hubSettingKey("hub.network"), false, "it has its own operation");
    assert.equal(hubSettingKey("hub.keepAwake"), true);
  });

  test("its keys and defaults are the documentation's, group by group", () => {
    const tables = documentedSettings();
    for (const group of ["hub", "defaults", "agents", "magic-context", "client", "session"] as const) {
      const table = tables.get(group) ?? assert.fail(`no table of ${group}`);
      // a setting never shown: the documentation names it as little as the agent's tools do
      const own = groupSettings(group).filter((entry) => entry.hidden !== true);
      assert.deepEqual([...table.keys()].sort(), own.map((entry) => entry.key).sort(), `${group}: the same keys`);
      for (const entry of own) {
        assert.equal(table.get(entry.key), documented(entry.default), `${group} ${entry.key}: the same default`);
      }
    }
  });

  test("the agents' group is the library's settings but the exclusions", () => {
    const schema = JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-coding-agent/package.json")), "schemas", "settings.schema.json"), "utf8")) as {
      properties: Record<string, unknown>;
    };
    // the keys the library reads only to migrate them (its Settings type leaves them out)
    const migrated = ["queueMode", "websockets", "showCacheMissNotices"];
    const library = Object.keys(schema.properties).filter((key) => !migrated.includes(key)).sort();
    assert.deepEqual(library, Object.keys(LIBRARY_KEYS).sort(), "the library's schema is its type");
    const covered = [...groupSettings("agents").map((entry) => entry.key), ...AGENT_SETTINGS_EXCLUDED].sort();
    assert.deepEqual(covered, library, "every key of the library: in the catalog, or excluded with its reason");
  });
});
