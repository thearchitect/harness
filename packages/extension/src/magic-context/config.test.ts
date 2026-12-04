// magic-context's configuration as the panel sets it: the user's file changed keeping its comments
// and its own format of a model (a string stays a string, its level the block's; an object keeps
// its shape), memory off unless chosen and on only with its dreamer, the project's keys the
// project's; a model chosen by reference is derived again when an agent starts, and an exact choice
// made elsewhere drops the reference.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { mcDefaults, mcPaths, mcRefresh, mcSet, mcView, type ResolveRef } from "./config.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function setup(user: string | undefined, project?: string) {
  const root = mkdtempSync(join(tmpdir(), "mc-"));
  roots.push(root);
  const paths = mcPaths(join(root, "project"), join(root, "hub", "model-refs.json"), { XDG_CONFIG_HOME: join(root, "config") }, join(root, "home"));
  for (const [path, text] of [[paths.user, user], [paths.project, project]] as const) {
    if (text !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    } else {
      // no such file
    }
  }
  return paths;
}

/** The catalog's families: haiku is haiku-4-5 until the test makes it haiku-5. */
let haiku = "anthropic/claude-haiku-4-5";
const resolve: ResolveRef = (ref) => (ref === "anthropic/haiku" ? { ok: true, model: haiku } : ref.includes("/") ? { ok: true, model: ref } : { ok: false, message: "no such family" });

const json = (path: string): Record<string, any> => JSON.parse(readFileSync(path, "utf8").replace(/\/\/.*$/gm, "")) as Record<string, any>;

const USER = `{
  // the historian writes the summaries
  "historian": { "pi": { "model": "deepseek/deepseek-flash" } },
  "cache_ttl": { "default": "59m" }
}
`;

test("its paths are magic-context's: XDG_CONFIG_HOME/cortexkit, the project's .cortexkit; the references are harness's", () => {
  assert.deepEqual(mcPaths("/p", "/r.json", {}, "/h"), { user: "/h/.config/cortexkit/magic-context.jsonc", project: "/p/.cortexkit/magic-context.jsonc", refs: "/r.json" });
});

test("defaults: memory off and the dreamer with it where nothing says, the comments kept; a choice stays", () => {
  const paths = setup(USER);
  mcDefaults(paths);
  const text = readFileSync(paths.user, "utf8");
  assert.match(text, /\/\/ the historian writes the summaries/);
  assert.deepEqual(mcView(paths), { historian: { model: "deepseek/deepseek-flash", source: "user" }, memory: { on: false, source: "user" }, dreamer: { model: undefined, source: "default" } });
  assert.match(text, /"disable": true/);
  mcSet(paths, { key: "memory", on: true }, resolve);
  mcDefaults(paths);
  assert.equal(mcView(paths).memory.on, true, "a chosen memory is kept");
});

test("no file at all: written with memory off", () => {
  const paths = setup(undefined);
  mcDefaults(paths);
  assert.equal(mcView(paths).memory.on, false);
});

test("memory on brings its dreamer (the historian's model where it has none) and its search; off takes them away", () => {
  const paths = setup(USER);
  mcDefaults(paths);
  const on = mcSet(paths, { key: "memory", on: true }, resolve);
  assert.deepEqual(on.dreamer, { model: "deepseek/deepseek-flash", source: "user" });
  const config = json(paths.user) as { memory: { enabled: boolean; auto_search: { enabled: boolean } }; dreamer: { disable: boolean } };
  assert.deepEqual([config.memory.enabled, config.memory.auto_search.enabled, config.dreamer.disable], [true, true, false]);
  assert.equal(mcSet(paths, { key: "dreamer", choice: { provider: "anthropic", id: "claude-haiku-4-5" } }, resolve).dreamer.model, "anthropic/claude-haiku-4-5");
  mcSet(paths, { key: "memory", on: false }, resolve);
  assert.throws(() => mcSet(paths, { key: "dreamer", choice: { provider: "x", id: "y" } }, resolve), /works with memory on/);
  assert.equal(mcSet(paths, { key: "historian", choice: { provider: "openai", id: "gpt-5-mini" } }, resolve).historian.model, "openai/gpt-5-mini");
});

test("a string entry stays a string, its level the block's; an object keeps its shape with its own level", () => {
  const plain = setup(USER);
  mcSet(plain, { key: "historian", choice: { provider: "c", id: "d", thinking: "high" } }, resolve);
  assert.deepEqual(json(plain.user).historian, { pi: { model: "c/d", thinking_level: "high" } });
  assert.match(readFileSync(plain.user, "utf8"), /\/\/ the historian writes the summaries/);
  assert.deepEqual(mcView(plain).historian, { model: "c/d", thinking: "high", source: "user" });
  mcSet(plain, { key: "historian", choice: { provider: "e", id: "f" } }, resolve);
  assert.deepEqual(json(plain.user).historian, { pi: { model: "e/f" } }, "a model without levels: no level of the block's");

  const shaped = setup(`{ "historian": { "pi": { "model": { "model": "a/b", "thinking_level": "low", "extra": 1 } } } }`);
  mcSet(shaped, { key: "historian", choice: { provider: "c", id: "d", thinking: "medium" } }, resolve);
  assert.deepEqual(json(shaped.user).historian, { pi: { model: { model: "c/d", thinking_level: "medium", extra: 1 } } });
  mcSet(shaped, { key: "historian", choice: { provider: "e", id: "f" } }, resolve);
  assert.deepEqual(json(shaped.user).historian.pi.model, { model: "e/f", thinking_level: "medium", extra: 1 }, "the object keeps what it says");
});

test("a reference: the file gets its model now; derived again at an agent's start; an exact choice elsewhere drops it", () => {
  haiku = "anthropic/claude-haiku-4-5";
  const paths = setup(USER);
  const view = mcSet(paths, { key: "historian", choice: { ref: "anthropic/haiku", thinking: "low" } }, resolve);
  assert.deepEqual(view.historian, { model: "anthropic/claude-haiku-4-5", thinking: "low", ref: "anthropic/haiku", source: "user" });
  assert.deepEqual(json(paths.user).historian, { pi: { model: "anthropic/claude-haiku-4-5", thinking_level: "low" } }, "magic-context's file holds exact models only");

  assert.deepEqual(mcRefresh(paths, resolve), [], "the same model: nothing changes");
  haiku = "anthropic/claude-haiku-5";
  assert.deepEqual(mcRefresh(paths, resolve), ["historian anthropic/haiku: anthropic/claude-haiku-4-5 → anthropic/claude-haiku-5"]);
  assert.deepEqual(json(paths.user).historian, { pi: { model: "anthropic/claude-haiku-5", thinking_level: "low" } });
  assert.equal(mcView(paths).historian.ref, "anthropic/haiku");

  // chosen exactly elsewhere (by hand, pi, OpenCode): the file wins, the reference goes
  writeFileSync(paths.user, readFileSync(paths.user, "utf8").replace("anthropic/claude-haiku-5", "openai/gpt-5-mini"));
  assert.equal(mcView(paths).historian.ref, undefined);
  haiku = "anthropic/claude-haiku-6";
  assert.deepEqual(mcRefresh(paths, resolve), []);
  assert.equal(json(paths.user).historian.pi.model, "openai/gpt-5-mini");
  assert.deepEqual(json(paths.refs), { version: 1 }, "the reference is dropped");

  // an exact choice here drops it too
  mcSet(paths, { key: "historian", choice: { ref: "anthropic/haiku" } }, resolve);
  mcSet(paths, { key: "historian", choice: { provider: "openai", id: "gpt-5-mini" } }, resolve);
  assert.equal(mcView(paths).historian.ref, undefined);
});

test("the project's keys are the project's: shown as such, not set; its dreamer comes back with its memory on", () => {
  const paths = setup(USER, `{ "memory": { "enabled": true }, "dreamer": { "disable": true, "pi": { "model": "p/q" } } }`);
  const view = mcView(paths);
  assert.deepEqual([view.memory, view.dreamer], [{ on: true, source: "project" }, { model: "p/q", source: "project" }]);
  assert.throws(() => mcSet(paths, { key: "memory", on: false }, resolve), /project's/);
  mcDefaults(paths);
  assert.doesNotMatch(readFileSync(paths.project, "utf8"), /"disable"/);
});
