// harness's own magic-context's configuration: its file in harness's home, the forced settings of
// live compaction alone written into it keeping its comments, the historian's model as the panel
// sets it in the file's own format (a string stays a string, its level the block's; an object keeps
// its shape), the project's keys the project's; a model chosen by reference is derived again when an
// agent starts, and an exact choice made elsewhere drops the reference.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { mcEnv, mcForce, mcPaths, mcRefresh, mcSet, mcView, type ResolveRef } from "./config.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function setup(user: string | undefined, project?: string) {
  const root = mkdtempSync(join(tmpdir(), "mc-"));
  roots.push(root);
  const paths = mcPaths(join(root, "project"), layoutOf(join(root, "home")));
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

/** The settings of live compaction alone, as magic-context's schema has their keys. */
const FORCED = {
  memory: { enabled: false, auto_search: { enabled: false }, git_commit_indexing: { enabled: false } },
  dreamer: { disable: true },
  smart_notes: { enabled: false },
  embedding: { provider: "off" },
};

test("its paths are harness's: ~/.harness/magic-context for its data and its file, the project's .cortexkit; the references are harness's", () => {
  const layout = layoutOf("/h/.harness");
  assert.deepEqual(mcPaths("/p", layout), { user: "/h/.harness/magic-context/magic-context.jsonc", project: "/p/.cortexkit/magic-context.jsonc", refs: "/h/.harness/hub/model-refs.json" });
  assert.deepEqual(mcEnv(layout), { MAGIC_CONTEXT_STORAGE_DIR: "/h/.harness/magic-context", MAGIC_CONTEXT_CONFIG_DIR: "/h/.harness/magic-context" });
});

test("forced: live compaction alone, whatever the file said, its comments and its other keys kept; written only when one differs", () => {
  const paths = setup(`{
  // the historian writes the summaries
  "historian": { "pi": { "model": "deepseek/deepseek-flash" } },
  "memory": { "enabled": true, "auto_search": { "enabled": true, "score_threshold": 0.7 } },
  "dreamer": { "disable": false, "pi": { "model": "p/q" } },
  "embedding": { "provider": "local" }
}
`);
  mcForce(paths);
  const text = readFileSync(paths.user, "utf8");
  assert.match(text, /\/\/ the historian writes the summaries/);
  const config = json(paths.user);
  assert.deepEqual(
    { memory: config.memory, dreamer: config.dreamer, smart_notes: config.smart_notes, embedding: config.embedding },
    { ...FORCED, memory: { ...FORCED.memory, auto_search: { enabled: false, score_threshold: 0.7 } }, dreamer: { disable: true, pi: { model: "p/q" } } },
  );
  assert.equal(config.historian.pi.model, "deepseek/deepseek-flash");

  // in a shape of its own that a write would change: nothing differs, nothing is written
  const compact = JSON.stringify(config);
  writeFileSync(paths.user, compact);
  mcForce(paths);
  assert.equal(readFileSync(paths.user, "utf8"), compact, "nothing differs: the file is not written");
});

test("no file at all: written with the forced settings", () => {
  const paths = setup(undefined);
  mcForce(paths);
  assert.deepEqual(json(paths.user), FORCED);
  assert.deepEqual(mcView(paths), { historian: { model: undefined, source: "default" } });
});

test("a file that starts with a BOM is read as magic-context reads it, its comments kept", () => {
  const paths = setup(`\uFEFF${USER}`);
  mcForce(paths);
  assert.match(readFileSync(paths.user, "utf8"), /\/\/ the historian writes the summaries/);
  assert.deepEqual(json(paths.user).embedding, FORCED.embedding);
  assert.equal(mcView(paths).historian.model, "deepseek/deepseek-flash");
});

test("a file whose value is not an object is refused, never read as empty", () => {
  for (const text of ["// nothing yet\nnull\n", "1\n", '"x"\n', "[]\n"]) {
    const paths = setup(text);
    assert.throws(() => mcForce(paths), /not an object/, JSON.stringify(text));
    assert.equal(readFileSync(paths.user, "utf8"), text, "the file is left as it is");
  }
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

  // chosen exactly elsewhere (by hand in its file): the file wins, the reference goes
  writeFileSync(paths.user, readFileSync(paths.user, "utf8").replace("anthropic/claude-haiku-5", "openai/gpt-5-mini"));
  assert.equal(mcView(paths).historian.ref, undefined);
  haiku = "anthropic/claude-haiku-6";
  assert.deepEqual(mcRefresh(paths, resolve), []);
  assert.equal(json(paths.user).historian.pi.model, "openai/gpt-5-mini");
  assert.deepEqual(json(paths.refs), { version: 2 }, "the reference is dropped");

  // an exact choice here drops it too
  mcSet(paths, { key: "historian", choice: { ref: "anthropic/haiku" } }, resolve);
  mcSet(paths, { key: "historian", choice: { provider: "openai", id: "gpt-5-mini" } }, resolve);
  assert.equal(mcView(paths).historian.ref, undefined);
});

test("the project's historian is the project's: shown as such, not set; harness never writes the project's file", () => {
  const project = `{ "historian": { "pi": { "model": "p/q" } }, "memory": { "enabled": true } }`;
  const paths = setup(USER, project);
  assert.deepEqual(mcView(paths).historian, { model: "p/q", source: "project" });
  assert.throws(() => mcSet(paths, { key: "historian", choice: { provider: "x", id: "y" } }, resolve), /project's/);
  mcForce(paths);
  assert.equal(readFileSync(paths.project, "utf8"), project);
});
