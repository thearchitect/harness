import { test } from "node:test";
import assert from "node:assert/strict";
import { clampLevel, familyRefs, joinThinking, parseModelRef, resolveModelRef, splitThinking, type CatalogModel } from "./model-ref.ts";

test("a model's id may hold a colon: a suffix is a thinking level only when it names one", () => {
  assert.deepEqual(parseModelRef("p/a:free"), { provider: "p", name: "a:free" });
  assert.deepEqual(parseModelRef("p/a:free:high"), { provider: "p", name: "a:free", thinking: "high" });
  assert.deepEqual(parseModelRef("anthropic/opus:medium"), { provider: "anthropic", name: "opus", thinking: "medium" });
  assert.equal(parseModelRef("p/a:"), undefined, "an empty suffix");
  assert.equal(parseModelRef("p/:high"), undefined, "a level without a model");
  assert.deepEqual(resolveModelRef("openrouter/x:free", [{ provider: "openrouter", id: "x:free" }]), { ok: true, model: { provider: "openrouter", id: "x:free" }, thinking: undefined, family: false });
});

test("a thinking suffix: split off, joined", () => {
  assert.deepEqual(splitThinking("anthropic/opus:high"), { base: "anthropic/opus", thinking: "high" });
  assert.deepEqual(splitThinking("anthropic/opus"), { base: "anthropic/opus" });
  assert.deepEqual(splitThinking("ollama/qwen:7b"), { base: "ollama/qwen:7b" }, "not a level: part of the id");
  assert.equal(joinThinking("a/b", "low"), "a/b:low");
  assert.equal(joinThinking("a/b", undefined), "a/b");
});

test("a level a model takes: its own, else the nearest below, else its lowest above off; none without levels", () => {
  const levels = ["off", "low", "medium", "high"];
  assert.equal(clampLevel(levels, "medium"), "medium");
  assert.equal(clampLevel(levels, "xhigh"), "high");
  assert.equal(clampLevel(levels, "minimal"), "off");
  assert.equal(clampLevel(["low", "high"], "minimal"), "low");
  assert.equal(clampLevel(levels, undefined), "medium", "nothing current: medium");
  assert.equal(clampLevel(["off"], "high"), undefined, "a model without levels");
  assert.equal(clampLevel([], "high"), undefined);
});

const catalog: CatalogModel[] = [
  "claude-opus-4-5",
  "claude-opus-4-5-20251101",
  "claude-opus-4-8",
  "claude-opus-5",
  "claude-opus-5-5",
  "claude-opus-5-5-fast",
  "claude-sonnet-5-5",
].map((id) => ({ provider: "anthropic", id }));
catalog.push(...["gpt-5.6-sol", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-10-sol"].map((id) => ({ provider: "openai-codex", id })));

test("a family resolves to its newest version by numbers, not by string order", () => {
  const cases: [string, string][] = [
    ["anthropic/opus", "claude-opus-5-5"],
    ["anthropic/sonnet", "claude-sonnet-5-5"],
    ["openai-codex/sol", "gpt-10-sol"],
  ];
  for (const [ref, expected] of cases) {
    const result = resolveModelRef(ref, catalog);
    assert.ok(result.ok, ref);
    assert.equal(result.model.id, expected, ref);
    assert.equal(result.family, true, ref);
  }
});

test("variants and dated snapshots never win over the family itself", () => {
  const withFastNewest = [...catalog, { provider: "anthropic", id: "claude-opus-9-fast" }];
  const result = resolveModelRef("anthropic/opus", withFastNewest);
  assert.ok(result.ok);
  assert.equal(result.model.id, "claude-opus-5-5");
});

test("an exact id is taken as is, and the thinking suffix is kept", () => {
  const result = resolveModelRef("anthropic/claude-opus-4-8:high", catalog);
  assert.ok(result.ok);
  assert.equal(result.model.id, "claude-opus-4-8");
  assert.equal(result.thinking, "high");
  assert.equal(result.family, false);
});

test("the catalog's family references, each with the model it names now", () => {
  const refs = Object.fromEntries(familyRefs(catalog).map(({ ref, model }) => [ref, model.id]));
  assert.equal(refs["anthropic/opus"], "claude-opus-5-5");
  assert.equal(refs["anthropic/sonnet"], "claude-sonnet-5-5");
  assert.equal(refs["openai-codex/sol"], "gpt-10-sol");
  assert.equal(refs["anthropic/claude"], undefined, "claude names opus and sonnet: ambiguous");
  assert.equal(refs["anthropic/fast"], "claude-opus-5-5-fast");
});

test("a reference that cannot resolve says why", () => {
  const missing = resolveModelRef("anthropic/haiku", catalog);
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.error, "not_found");

  const invalid = resolveModelRef("opus", catalog);
  assert.equal(!invalid.ok && invalid.error, "invalid");

  // a suffix that is no thinking level is part of the id: no such model
  const notALevel = resolveModelRef("anthropic/opus:loud", catalog);
  assert.equal(!notALevel.ok && notALevel.error, "not_found");

  const twoFamilies = resolveModelRef("x/mini", [
    { provider: "x", id: "alpha-mini-2" },
    { provider: "x", id: "beta-mini-3" },
  ]);
  assert.equal(!twoFamilies.ok && twoFamilies.error, "ambiguous");
});
