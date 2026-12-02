// The user's favorite models (pi's `enabledModels`, the models Ctrl+P cycles) as harness reads and
// writes them. A pattern is a reference (`anthropic/opus:high`, resolved by harness's own rules, so
// it names the newest model of its family as everywhere else), an exact model, or pi's glob or bare
// id (resolved by pi). The level a pattern pins is the favorite's. Harness reads them afresh each
// time (another agent may have changed them), hands them to the session as its scoped models, and
// cycles through them itself, so a reference stays what the session follows.

import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { resolveModelScopeWithDiagnostics, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { Favorite, ModelChoice, ModelListing } from "#protocol/hap.ts";
import { joinThinking, resolveModelRef, splitThinking } from "#protocol/model-ref.ts";
import type { HarnessController } from "#extension/index.ts";

type Resolved = Favorite & { model: Model<Api> };

/** pi's own patterns: globs, and bare ids without a provider. */
function piPattern(base: string): boolean {
  return /[*?[]/.test(base) || !base.includes("/");
}

/** The user's favorites as their patterns name them now, in their order. */
async function resolveFavorites(session: AgentSession): Promise<Resolved[]> {
  await session.settingsManager.reload();
  const patterns = session.settingsManager.getEnabledModels() ?? [];
  const all = session.modelRuntime.getModels() as Model<Api>[];
  const catalog = all.map((model) => ({ provider: model.provider, id: model.id }));
  const found: Resolved[] = [];
  for (const pattern of patterns) {
    const { base, thinking } = splitThinking(pattern);
    if (piPattern(base)) {
      const { scopedModels } = await resolveModelScopeWithDiagnostics([pattern], session.modelRuntime);
      for (const scoped of scopedModels) {
        const model = scoped.model as Model<Api>;
        found.push({ pattern, provider: model.provider, id: model.id, ...(scoped.thinkingLevel !== undefined ? { thinking: scoped.thinkingLevel } : {}), thinkingLevels: getSupportedThinkingLevels(model), model });
      }
    } else {
      const resolved = resolveModelRef(base, catalog);
      const model = resolved.ok ? all.find((candidate) => candidate.provider === resolved.model.provider && candidate.id === resolved.model.id) : undefined;
      if (resolved.ok && model !== undefined) {
        found.push({ pattern, ...(resolved.family ? { ref: base } : {}), provider: model.provider, id: model.id, ...(thinking !== undefined ? { thinking } : {}), thinkingLevels: getSupportedThinkingLevels(model), model });
      } else {
        // names no model now: left out, as pi leaves out a pattern that matches nothing
      }
    }
  }
  const key = (favorite: Resolved): string => favorite.ref ?? `${favorite.provider}/${favorite.id}`;
  return found.filter((favorite, index) => found.findIndex((other) => key(other) === key(favorite)) === index);
}

/** The session cycles through them (pi's scoped models), each with its pinned level. */
function applyFavorites(session: AgentSession, favorites: Resolved[]): void {
  const models = favorites.filter((favorite, index) => favorites.findIndex((other) => other.model === favorite.model) === index);
  session.setScopedModels(models.map((favorite) => ({ model: favorite.model, ...(favorite.thinking !== undefined ? { thinkingLevel: favorite.thinking as never } : {}) })));
}

function locked(session: AgentSession): string | undefined {
  return session.settingsManager.getProjectSettings().enabledModels !== undefined ? "the favorites are the project's (.harness/settings.json)" : undefined;
}

/** The models a list offers: every available one with its thinking levels, the favorites, whether they can change, the levels the lists set. */
export async function modelListing(session: AgentSession, controller: HarnessController): Promise<ModelListing> {
  const favorites = await resolveFavorites(session);
  applyFavorites(session, favorites);
  const why = locked(session);
  return {
    models: (session.modelRuntime.getAvailableSnapshot() as Model<Api>[]).map((model) => ({ provider: model.provider, id: model.id, name: model.name, thinkingLevels: getSupportedThinkingLevels(model) })),
    favorites: favorites.map(({ model: _model, ...favorite }) => favorite),
    ...(why !== undefined ? { favoritesLocked: why } : {}),
    levels: controller.modelLevels(),
  };
}

/** The model a choice names, as favorites and levels are kept by: `provider/family` or `provider/id`. */
function modelOf(choice: ModelChoice): string {
  return "ref" in choice ? splitThinking(choice.ref).base : `${choice.provider}/${choice.id}`;
}

/**
 * The favorites' patterns with `change` applied to the one naming `model` (at: its index, -1: none).
 * pi's own patterns are written out as the exact models they name now, as pi's /scoped-models saves them;
 * references and exact models stay as they are.
 */
async function writeFavorites(session: AgentSession, change: (patterns: string[], at: number) => string[], model: string): Promise<void> {
  const favorites = await resolveFavorites(session);
  const patterns = (session.settingsManager.getEnabledModels() ?? []).flatMap((pattern) =>
    piPattern(splitThinking(pattern).base) ? favorites.filter((favorite) => favorite.pattern === pattern).map((favorite) => joinThinking(`${favorite.provider}/${favorite.id}`, favorite.thinking)) : [pattern],
  );
  const next = change(patterns, patterns.findIndex((candidate) => splitThinking(candidate).base === model));
  session.settingsManager.setEnabledModels(next.length > 0 ? next : undefined);
  await session.settingsManager.flush();
}

/** A model into the favorites (with the level chosen with it, pinned) or out of them. */
export async function setFavorite(session: AgentSession, controller: HarnessController, choice: ModelChoice, on: boolean): Promise<ModelListing> {
  const why = locked(session);
  if (why !== undefined) {
    throw new Error(why);
  } else {
    const model = modelOf(choice);
    const pattern = joinThinking(model, choice.thinking);
    await writeFavorites(session, (patterns, at) => (!on ? patterns.filter((_, index) => index !== at) : at >= 0 ? patterns.map((candidate, index) => (index === at ? pattern : candidate)) : [...patterns, pattern]), model);
    return modelListing(session, controller);
  }
}

/**
 * A model list set a model's level: kept for every list (the hub's defaults), and pinned to the
 * model's favorite if it is one and the favorites are the user's. The session's own level stays.
 */
export async function setModelLevel(session: AgentSession, controller: HarnessController, choice: ModelChoice): Promise<ModelListing> {
  const model = modelOf(choice);
  if (choice.thinking === undefined) {
    throw new Error(`${model}: no thinking level to keep`);
  } else {
    controller.setModelLevel(model, choice.thinking);
    const pattern = joinThinking(model, choice.thinking);
    const favorite = (await resolveFavorites(session)).some((candidate) => (candidate.ref ?? `${candidate.provider}/${candidate.id}`) === model);
    if (favorite && locked(session) === undefined) {
      await writeFavorites(session, (patterns, at) => patterns.map((candidate, index) => (index === at ? pattern : candidate)), model);
    } else {
      // not a favorite, or the favorites are the project's
    }
    return modelListing(session, controller);
  }
}

/**
 * Ctrl+P: the next favorite (or the previous), from the one the session follows or uses now; a
 * reference is selected as one the session follows. Without favorites, pi cycles every model.
 */
export async function cycleFavorites(session: AgentSession, controller: HarnessController, direction: "forward" | "backward"): Promise<unknown> {
  const favorites = await resolveFavorites(session);
  applyFavorites(session, favorites);
  if (favorites.length === 0) {
    return session.cycleModel(direction);
  } else {
    const followed = controller.state().model?.ref;
    const base = followed !== undefined ? splitThinking(followed).base : undefined;
    const current = session.model;
    const at = [
      favorites.findIndex((favorite) => base !== undefined && favorite.ref === base),
      favorites.findIndex((favorite) => base === undefined && favorite.ref === undefined && favorite.provider === current?.provider && favorite.id === current?.id),
      favorites.findIndex((favorite) => favorite.provider === current?.provider && favorite.id === current?.id),
    ].find((index) => index >= 0);
    const step = direction === "forward" ? 1 : -1;
    const index = at === undefined ? (direction === "forward" ? 0 : favorites.length - 1) : (at + step + favorites.length) % favorites.length;
    const next = favorites[index] as Resolved;
    await controller.selectModel(next.ref !== undefined ? { ref: next.ref, ...(next.thinking !== undefined ? { thinking: next.thinking } : {}) } : { provider: next.provider, id: next.id, ...(next.thinking !== undefined ? { thinking: next.thinking } : {}) });
    return { model: session.model, thinkingLevel: session.thinkingLevel, isScoped: true };
  }
}
