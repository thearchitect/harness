// The historian's model when nobody chose one: without it magic-context compresses no history. The
// junior model of the first provider the operator is connected to — in the order of their logins —
// by its family, so that a newer one of it is taken as it comes; at a low level: it summarizes.
//
// A table, not the cheapest price: the cheapest models of a provider that resells others' are
// classifiers and the like, which cannot summarize. A provider not in it is passed over. pi's own
// providers alone: the historian runs in a process of pi's, which knows none of harness's.

import type { ModelChoice } from "#protocol/hap.ts";
import { clampLevel } from "#protocol/model-ref.ts";

/** A provider's junior model: a family (resolved to its newest), or an exact id where no family names it alone. */
export const JUNIOR_MODELS: Record<string, { family: string } | { id: string }> = {
  anthropic: { family: "haiku" },
  "github-copilot": { family: "haiku" },
  openai: { family: "luna" },
  "openai-codex": { family: "luna" },
  azure: { family: "luna" },
  google: { family: "lite" },
  "google-vertex": { family: "lite" },
  deepseek: { family: "flash" },
  zai: { family: "flash" },
  "zai-coding-cn": { family: "flash" },
  xiaomi: { family: "flash" },
  "kimi-coding": { family: "coding" },
  moonshotai: { family: "code" },
  meta: { family: "ember" },
  xai: { family: "grok" },
  mistral: { id: "ministral-8b-latest" },
  minimax: { id: "MiniMax-M3.1-Flash" },
  "minimax-cn": { id: "MiniMax-M3.1-Flash" },
};

const LEVEL = "low";

/** What the choice needs of the agent's catalog. */
export type HistorianCatalog = {
  /** A reference's model now (`provider/id`); undefined: it names none. */
  resolve(ref: string): string | undefined;
  /** A model's thinking levels; undefined: the catalog has no such model. */
  levels(model: string): readonly string[] | undefined;
};

/** The historian's model of the first of `connected` (in the order of logins) that has one; undefined: none has. */
export function historianChoice(connected: readonly string[], catalog: HistorianCatalog): ModelChoice | undefined {
  for (const provider of connected) {
    const junior = Object.hasOwn(JUNIOR_MODELS, provider) ? JUNIOR_MODELS[provider] : undefined;
    const model = junior === undefined ? undefined : "family" in junior ? catalog.resolve(`${provider}/${junior.family}`) : `${provider}/${junior.id}`;
    const levels = model !== undefined ? catalog.levels(model) : undefined;
    if (junior !== undefined && levels !== undefined) {
      const thinking = clampLevel(levels, LEVEL);
      const level = thinking !== undefined ? { thinking } : {};
      return "family" in junior ? { ref: `${provider}/${junior.family}`, ...level } : { provider, id: junior.id, ...level };
    } else {
      // not in the table, or its model is not in this catalog: the next one
    }
  }
  return undefined;
}
