/**
 * Tests of the defaults of new sessions (settings.ts): the `defaults` document, its formats and
 * its problems, and the partial update.
 *   node --test settings.test.ts
 */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { DocumentProblem } from "#protocol/documents/document.ts";
import { DEFAULTS } from "#protocol/documents/kinds.ts";
import { BUILTIN_DEFAULTS, DEFAULTS_FILE, defaultsFile, saveDefault, saveModelLevel } from "./settings.ts";

describe("defaults of new sessions", () => {
  let dir: string;
  let path: string;
  let problems: DocumentProblem[];
  const file = () => defaultsFile(path, (problem) => problems.push(problem));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "harness-settings-"));
    path = join(dir, DEFAULTS_FILE);
    problems = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("nothing saved yet: no madness, no problem", () => {
    assert.deepEqual(file().read(), { madness: false });
    assert.deepEqual(problems, []);
  });

  test("the formats before: a missing value takes its built-in default, a key of an earlier harness goes (the variant with SIMPLE)", () => {
    writeFileSync(path, JSON.stringify({ variant: "simple", madness: true, foreground: false, implementer: "builder" }));
    assert.deepEqual(file().read(), { madness: true });
    writeFileSync(path, JSON.stringify({ variant: "simple" }));
    assert.deepEqual(file().read(), { madness: false });
    writeFileSync(path, JSON.stringify({ version: 1, variant: "simple", madness: true, model: "anthropic/opus:medium" }));
    assert.deepEqual(file().read(), { madness: true, model: "anthropic/opus:medium" });
    assert.deepEqual(problems, []);
  });

  for (const [name, content, problem] of [
    ["broken JSON", "{ variant", "unparsable"],
    ["not an object", "[]", "invalid"],
    ["madness not a boolean", JSON.stringify({ madness: "yes" }), "invalid"],
    ["modelLevels not models to levels", JSON.stringify({ modelLevels: { opus: "high" } }), "invalid"],
    ["modelLevels with an empty level", JSON.stringify({ modelLevels: { "anthropic/opus": "" } }), "invalid"],
  ] as const) {
    test(`${name}: built-in defaults, the file set aside and told`, () => {
      writeFileSync(path, content);
      assert.deepEqual(file().read(), BUILTIN_DEFAULTS);
      assert.equal(problems[0]?.problem, problem);
      assert.equal(problems[0]?.restored, "initial");
      assert.ok(readdirSync(dir).some((name) => name.startsWith(`${DEFAULTS_FILE}.corrupt-`)));
    });
  }

  test("saving one default keeps the others, in the current format, its last good copy beside it", () => {
    const defaults = file();
    saveDefault(defaults, "madness", true);
    saveDefault(defaults, "model", "anthropic/opus:medium");
    saveDefault(defaults, "madness", false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { version: DEFAULTS.version, madness: false, model: "anthropic/opus:medium" });
    assert.deepEqual(readdirSync(dir).sort(), [DEFAULTS_FILE, `${DEFAULTS_FILE}.bak`]);
  });

  test("a model's level: one model's set again, the others and every other default kept", () => {
    const defaults = file();
    saveDefault(defaults, "madness", true);
    saveModelLevel(defaults, "anthropic/opus", "high");
    saveModelLevel(defaults, "openai/gpt-5", "low");
    saveModelLevel(defaults, "anthropic/opus", "medium");
    assert.deepEqual(defaults.read(), { madness: true, modelLevels: { "anthropic/opus": "medium", "openai/gpt-5": "low" } });
  });
});
