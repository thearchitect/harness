// What magic-context kept before harness had its own: copied once into ~/.harness/magic-context, the
// originals untouched, private; nothing when harness's own is there; an empty directory when there
// was nothing; magic-context's own rules for where it kept them. A hub given the sources copies at
// its start and logs it.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { readLogs } from "./log-files.ts";
import { Hub } from "./hub.ts";
import { copyMagicContext, magicContextSources, type MagicContextSources } from "./magic-context.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function root(): string {
  const made = mkdtempSync(join(tmpdir(), "mc-copy-"));
  roots.push(made);
  return made;
}

/** magic-context's data (its database, a directory of its models) and its configuration, as another program kept them. */
function sources(at: string): MagicContextSources {
  const from = magicContextSources({}, at);
  mkdirSync(join(from.data, "models"), { recursive: true });
  writeFileSync(join(from.data, "context.db"), "the database");
  writeFileSync(join(from.data, "models", "model.bin"), "weights");
  mkdirSync(join(from.config, ".."), { recursive: true });
  writeFileSync(from.config, `{ "historian": { "pi": { "model": "a/b" } } }`);
  return from;
}

test("magic-context's places: its data under XDG_DATA_HOME or ~/.local/share, its configuration under an absolute XDG_CONFIG_HOME or ~/.config", () => {
  assert.deepEqual(magicContextSources({}, "/h"), { data: "/h/.local/share/cortexkit/magic-context", config: "/h/.config/cortexkit/magic-context.jsonc" });
  assert.deepEqual(magicContextSources({ XDG_DATA_HOME: "/d", XDG_CONFIG_HOME: "/c" }, "/h"), { data: "/d/cortexkit/magic-context", config: "/c/cortexkit/magic-context.jsonc" });
  assert.deepEqual(magicContextSources({ XDG_DATA_HOME: " ", XDG_CONFIG_HOME: "relative" }, "/h"), { data: "/h/.local/share/cortexkit/magic-context", config: "/h/.config/cortexkit/magic-context.jsonc" });
});

test("copied once: data and configuration into harness's own, private, the originals untouched; then nothing", () => {
  const at = root();
  const from = sources(at);
  const home = join(at, ".harness");
  const target = layoutOf(home).magicContext;

  assert.deepEqual(copyMagicContext(home, from), { data: from.data, config: from.config });
  assert.equal(readFileSync(join(target, "context.db"), "utf8"), "the database");
  assert.equal(readFileSync(join(target, "models", "model.bin"), "utf8"), "weights");
  assert.equal(readFileSync(join(target, "magic-context.jsonc"), "utf8"), `{ "historian": { "pi": { "model": "a/b" } } }`);
  assert.equal(statSync(target).mode & 0o777, 0o700);
  assert.equal(readFileSync(join(from.data, "context.db"), "utf8"), "the database", "the original stays");
  assert.ok(existsSync(from.config));
  assert.ok(!existsSync(`${target}.copying`));

  writeFileSync(join(from.data, "context.db"), "changed by its other program");
  assert.equal(copyMagicContext(home, from), undefined, "harness's own is there: nothing copied");
  assert.equal(readFileSync(join(target, "context.db"), "utf8"), "the database");
});

test("nothing kept before: an empty directory of harness's own; a copy cut short is made again", () => {
  const at = root();
  const home = join(at, ".harness");
  const target = layoutOf(home).magicContext;
  mkdirSync(`${target}.copying`, { recursive: true });
  writeFileSync(join(`${target}.copying`, "half"), "of a copy cut short");

  assert.deepEqual(copyMagicContext(home, magicContextSources({}, at)), {});
  assert.deepEqual(readdirSync(target), []);
  assert.ok(!existsSync(`${target}.copying`));
});

test("a hub given the sources copies them at its start and logs it; a hub without them copies nothing", async () => {
  const at = root();
  const from = sources(at);
  const home = join(at, ".harness");
  const hub = new Hub({ name: "test", dataDir: home, harnessVersion: "test", updates: { env: { HARNESS_UPDATE_CHECK: "off" } }, magicContextFrom: from });
  try {
    assert.equal(readFileSync(join(layoutOf(home).magicContext, "context.db"), "utf8"), "the database");
    const copied = readLogs(layoutOf(home).log, { sources: ["hub"] }).filter((record) => record.event === "magic_context_copied");
    assert.deepEqual(
      copied.map((record) => [record.data, record.config]),
      [[from.data, from.config]],
    );
  } finally {
    await hub.close();
  }

  const other = join(at, "other");
  const without = new Hub({ name: "test", dataDir: other, harnessVersion: "test", updates: { env: { HARNESS_UPDATE_CHECK: "off" } } });
  try {
    assert.ok(!existsSync(layoutOf(other).magicContext));
  } finally {
    await without.close();
  }
});
