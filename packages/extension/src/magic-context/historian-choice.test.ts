// The historian's model nobody chose: the junior model of the first provider signed in to; every row
// of the table names a model of pi's catalog (an update of pi that drops a family fails here); a
// choice made, the project's, or a historian turned off is never touched; of agents starting
// together one gives it.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { resolveModelRef } from "#protocol/model-ref.ts";
import { mcGiveHistorian, mcHistorianMissing, mcPaths, mcView, type ResolveRef } from "./config.ts";
import { historianChoice, JUNIOR_MODELS, type HistorianCatalog } from "./historian-choice.ts";

const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** pi's own catalog, with nothing of this machine's. */
async function piCatalog(): Promise<HistorianCatalog> {
  const root = mkdtempSync(join(tmpdir(), "mc-catalog-"));
  roots.push(root);
  const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: join(root, "models.json"), allowModelNetwork: false });
  const models = runtime.getModels();
  return {
    resolve: (ref) => {
      const resolved = resolveModelRef(ref, models.map(({ provider, id }) => ({ provider, id })));
      return resolved.ok ? `${resolved.model.provider}/${resolved.model.id}` : undefined;
    },
    levels: (name) => {
      const model = models.find(({ provider, id }) => `${provider}/${id}` === name);
      return model !== undefined ? getSupportedThinkingLevels(model) : undefined;
    },
  };
}

test("every provider of the table has its junior model in pi's catalog", async () => {
  const catalog = await piCatalog();
  assert.deepEqual(Object.keys(JUNIOR_MODELS).filter((provider) => historianChoice([provider], catalog) === undefined), []);
});

test("the first provider signed in to that has one, at the low level; one the table does not know is passed over", async () => {
  const catalog = await piCatalog();
  assert.deepEqual(historianChoice(["openrouter", "openai-codex", "anthropic"], catalog), { ref: "openai-codex/luna", thinking: "low" });
  const haiku = historianChoice(["anthropic", "openai-codex"], catalog);
  assert.ok(haiku !== undefined && "ref" in haiku && haiku.ref === "anthropic/haiku");
  assert.equal(historianChoice(["openrouter", "toString"], catalog), undefined);
  assert.equal(historianChoice([], catalog), undefined);
});

const resolve: ResolveRef = (ref) => (ref === "anthropic/haiku" ? { ok: true, model: "anthropic/claude-haiku-5-5" } : { ok: false, message: "no such family" });

function setup(user?: string, project?: string) {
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

test("given once, as a choice of the panel is: with its reference; the next agent finds it there", () => {
  const paths = setup();
  assert.ok(mcHistorianMissing(paths));
  assert.equal(mcGiveHistorian(paths, { ref: "anthropic/haiku", thinking: "low" }, resolve), "anthropic/claude-haiku-5-5");
  assert.deepEqual(mcView(paths).historian, { model: "anthropic/claude-haiku-5-5", thinking: "low", ref: "anthropic/haiku", source: "user" });
  // another agent that found none a moment before
  assert.equal(mcGiveHistorian(paths, { provider: "mistral", id: "ministral-8b-latest" }, resolve), undefined);
  assert.equal(mcView(paths).historian.model, "anthropic/claude-haiku-5-5");
});

test("a model chosen, the project's, or a historian turned off: nothing is given", () => {
  const cases = [
    setup('{ "historian": { "pi": { "model": "a/b" } } }'),
    setup(undefined, '{ "historian": { "pi": { "model": "a/b" } } }'),
    setup('{ "historian": { "disable": true } }'),
    setup(undefined, '{ "historian": { "disable": true } }'),
  ];
  for (const paths of cases) {
    const before = [paths.user, paths.project].map((path) => { try { return readFileSync(path, "utf8"); } catch { return undefined; } });
    assert.equal(mcHistorianMissing(paths), false);
    assert.equal(mcGiveHistorian(paths, { ref: "anthropic/haiku" }, resolve), undefined);
    assert.deepEqual([paths.user, paths.project].map((path) => { try { return readFileSync(path, "utf8"); } catch { return undefined; } }), before);
  }
});
