/**
 * Tests of the defaults of new sessions (settings.ts): the harness.json
 * contract, its failure modes and the partial update.
 *   node --test settings.test.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { BUILTIN_DEFAULTS, DEFAULTS_FILE, loadDefaults, saveDefault, saveImplementerModel, saveModelLevel } from "./settings.ts";

describe("defaults of new sessions", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "harness-settings-"));
    path = join(dir, DEFAULTS_FILE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("nothing saved yet: advanced, no madness, in the foreground, no problem", () => {
    assert.deepEqual(loadDefaults(path), { defaults: { variant: "advanced", madness: false, foreground: true } });
  });

  test("saved values are read back; a missing one takes its built-in default; an implementer left by an earlier harness is not read", () => {
    writeFileSync(path, JSON.stringify({ variant: "simple", madness: true, foreground: false, implementer: "builder" }));
    assert.deepEqual(loadDefaults(path), { defaults: { variant: "simple", madness: true, foreground: false } });
    writeFileSync(path, JSON.stringify({ variant: "simple" }));
    assert.deepEqual(loadDefaults(path), { defaults: { variant: "simple", madness: false, foreground: true } });
  });

  for (const [name, content, problem] of [
    ["broken JSON", "{ variant", /JSON/],
    ["not an object", "[]", /not a JSON object/],
    ["unknown variant", JSON.stringify({ variant: "plan" }), /variant must be/],
    ["madness not a boolean", JSON.stringify({ madness: "yes" }), /madness must be/],
    ["foreground not a boolean", JSON.stringify({ foreground: 1 }), /foreground must be/],
    ["implementerModels not references", JSON.stringify({ implementerModels: { builder: "opus" } }), /implementerModels must map/],
    ["modelLevels not models to levels", JSON.stringify({ modelLevels: { opus: "high" } }), /modelLevels must map/],
    ["modelLevels with an empty level", JSON.stringify({ modelLevels: { "anthropic/opus": "" } }), /modelLevels must map/],
  ] as const) {
    test(`${name}: built-in defaults and the problem`, () => {
      writeFileSync(path, content);
      const result = loadDefaults(path);
      assert.deepEqual(result.defaults, BUILTIN_DEFAULTS);
      assert.match(result.problem ?? "", problem);
    });
  }

  test("saving one default keeps the others, drops an earlier harness's implementer, leaves no temporary or lock file", () => {
    writeFileSync(path, JSON.stringify({ implementer: "builder" }));
    saveDefault(path, "madness", true);
    saveDefault(path, "variant", "simple");
    saveDefault(path, "madness", false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { variant: "simple", madness: false, foreground: true });
    assert.deepEqual(readdirSync(dir), [DEFAULTS_FILE]);
  });

  test("an implementer's model: one profile's changed or dropped, the others and every other default kept", () => {
    saveDefault(path, "madness", true);
    saveImplementerModel(path, "builder", "claude-code/opus:high");
    saveImplementerModel(path, "explorer", "openai-codex/sol:low");
    saveImplementerModel(path, "builder", "claude-code/sonnet:medium");
    assert.deepEqual(loadDefaults(path).defaults.implementerModels, { builder: "claude-code/sonnet:medium", explorer: "openai-codex/sol:low" });
    saveImplementerModel(path, "explorer", undefined);
    saveImplementerModel(path, "builder", undefined);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { variant: "advanced", madness: true, foreground: true }, "none left: no key");
  });

  test("a model's level: one model's set again, the others and every other default kept", () => {
    saveDefault(path, "madness", true);
    saveModelLevel(path, "anthropic/opus", "high");
    saveModelLevel(path, "openai/gpt-5", "low");
    saveModelLevel(path, "anthropic/opus", "medium");
    assert.deepEqual(loadDefaults(path).defaults, { variant: "advanced", madness: true, foreground: true, modelLevels: { "anthropic/opus": "medium", "openai/gpt-5": "low" } });
  });

  test("an unwritable place throws", () => {
    assert.throws(() => saveDefault(join(dir, "missing", DEFAULTS_FILE), "madness", true));
  });
});
