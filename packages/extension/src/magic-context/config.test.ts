// magic-context's configuration as the panel sets it: the user's file changed keeping its comments,
// memory off unless chosen and on only with its dreamer, the project's keys the project's.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { mcDefaults, mcPaths, mcSet, mcView } from "./config.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function setup(user: string | undefined, project?: string) {
  const root = mkdtempSync(join(tmpdir(), "mc-"));
  roots.push(root);
  const paths = mcPaths(join(root, "project"), { XDG_CONFIG_HOME: join(root, "config") }, join(root, "home"));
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

const USER = `{
  // the historian writes the summaries
  "historian": { "pi": { "model": "deepseek/deepseek-flash" } },
  "cache_ttl": { "default": "59m" }
}
`;

test("its paths are magic-context's: XDG_CONFIG_HOME/cortexkit, the project's .cortexkit", () => {
  assert.deepEqual(mcPaths("/p", {}, "/h"), { user: "/h/.config/cortexkit/magic-context.jsonc", project: "/p/.cortexkit/magic-context.jsonc" });
});

test("defaults: memory off and the dreamer with it where nothing says, the comments kept; a choice stays", () => {
  const paths = setup(USER);
  mcDefaults(paths);
  const text = readFileSync(paths.user, "utf8");
  assert.match(text, /\/\/ the historian writes the summaries/);
  assert.deepEqual(mcView(paths), { historian: { model: "deepseek/deepseek-flash", source: "user" }, memory: { on: false, source: "user" }, dreamer: { model: undefined, source: "default" } });
  assert.match(text, /"disable": true/);
  mcSet(paths, { key: "memory", on: true });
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
  const on = mcSet(paths, { key: "memory", on: true });
  assert.deepEqual(on.dreamer, { model: "deepseek/deepseek-flash", source: "user" });
  const config = JSON.parse(readFileSync(paths.user, "utf8").replace(/\/\/.*$/gm, "")) as { memory: { enabled: boolean; auto_search: { enabled: boolean } }; dreamer: { disable: boolean } };
  assert.deepEqual([config.memory.enabled, config.memory.auto_search.enabled, config.dreamer.disable], [true, true, false]);
  assert.equal(mcSet(paths, { key: "dreamer", model: "anthropic/claude-haiku-4-5" }).dreamer.model, "anthropic/claude-haiku-4-5");
  mcSet(paths, { key: "memory", on: false });
  assert.throws(() => mcSet(paths, { key: "dreamer", model: "x/y" }), /works with memory on/);
  assert.equal(mcSet(paths, { key: "historian", model: "openai/gpt-5-mini" }).historian.model, "openai/gpt-5-mini");
});

test("a model given with its thinking level keeps it when the model changes", () => {
  const paths = setup(`{ "historian": { "pi": { "model": { "model": "a/b", "thinking_level": "low" } } } }`);
  mcSet(paths, { key: "historian", model: "c/d" });
  assert.match(readFileSync(paths.user, "utf8"), /"thinking_level": "low"/);
  assert.equal(mcView(paths).historian.model, "c/d");
});

test("the project's keys are the project's: shown as such, not set; its dreamer comes back with its memory on", () => {
  const paths = setup(USER, `{ "memory": { "enabled": true }, "dreamer": { "disable": true, "pi": { "model": "p/q" } } }`);
  const view = mcView(paths);
  assert.deepEqual([view.memory, view.dreamer], [{ on: true, source: "project" }, { model: "p/q", source: "project" }]);
  assert.throws(() => mcSet(paths, { key: "memory", on: false }), /project's/);
  mcDefaults(paths);
  assert.doesNotMatch(readFileSync(paths.project, "utf8"), /"disable"/);
});
