// Model references without a version (plan 6.2, M1/M2): `anthropic/opus[:medium]` is the newest
// `opus` of the catalog when it is chosen. The session records the reference next to pi's model
// choice (`harness-model-ref`); opening the session resolves it again, so a model gone from the
// catalog gives way to its successor with a notice. Choosing an exact model drops the reference.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { joinThinking, resolveModelRef, splitThinking, type ThinkingSuffix } from "#protocol/model-ref.ts";
import type { ModelRef } from "#protocol/state.ts";
import { ENTRY, type ModelRefEntry } from "#protocol/entry-types.ts";
import { customData, ENTRY_TYPES, isCustom, writeEntry } from "#protocol/documents/entries.ts";

/** The session's model reference entries: `ref` undefined, the user chose an exact model. */
const MODEL_REF_ENTRY = ENTRY.modelRef;

export type ModelRefOutcome = { ok: true; resolved: string; changed: boolean } | { ok: false; message: string };

function catalog(ctx: ExtensionContext): { provider: string; id: string }[] {
  return ctx.modelRegistry.getAll().map((model) => ({ provider: model.provider, id: model.id }));
}

export function lastModelRef(ctx: ExtensionContext): ModelRefEntry | undefined {
  const entry = ctx.sessionManager.getBranch().findLast((candidate) => isCustom(ENTRY_TYPES.modelRef, candidate));
  return customData<ModelRefEntry>(ENTRY_TYPES.modelRef, entry);
}

export class ModelRefs {
  private readonly pi: ExtensionAPI;
  /** The reference the session follows now, for HarnessState (clients show "ref → id"). */
  private readonly publish: (model: ModelRef | undefined) => void;
  /** Set while the extension itself selects a model, so its own choice does not drop the reference. */
  private selecting = false;

  constructor(pi: ExtensionAPI, publish: (model: ModelRef | undefined) => void) {
    this.pi = pi;
    this.publish = publish;
  }

  /** Resolves `ref` and selects the model (and thinking level), recording the reference. */
  async apply(ctx: ExtensionContext, ref: string, previous?: string): Promise<ModelRefOutcome> {
    const resolved = resolveModelRef(ref, catalog(ctx));
    if (!resolved.ok) {
      return { ok: false, message: resolved.message };
    } else {
      const model = ctx.modelRegistry.find(resolved.model.provider, resolved.model.id);
      const id = `${resolved.model.provider}/${resolved.model.id}`;
      if (model === undefined) {
        return { ok: false, message: `${ref}: ${id} is not in the model registry` };
      } else {
        const changed = ctx.model?.provider !== model.provider || ctx.model?.id !== model.id;
        this.selecting = true;
        try {
          if (changed && !(await this.pi.setModel(model))) {
            return { ok: false, message: `${ref}: ${id} has no configured credentials (/login)` };
          } else {
            // selected, or already the session's model
          }
          this.setThinking(resolved.thinking);
        } finally {
          this.selecting = false;
        }
        const last = lastModelRef(ctx);
        if (last?.ref !== ref || last.resolved !== id) {
          this.pi.appendEntry<ModelRefEntry>(MODEL_REF_ENTRY, writeEntry(ENTRY_TYPES.modelRef, { ref, resolved: id, ...(previous !== undefined && previous !== id ? { previous } : {}) }));
        } else {
          // the session follows it to this model already
        }
        this.publish({ ref, resolved: id });
        return { ok: true, resolved: id, changed };
      }
    }
  }

  private setThinking(thinking: ThinkingSuffix | undefined): void {
    if (thinking !== undefined) {
      this.pi.setThinkingLevel(thinking as never);
    } else {
      // the reference names no thinking level
    }
  }

  /** Opening a session: its reference resolves again; a newer model replaces the recorded one. */
  async refresh(ctx: ExtensionContext): Promise<void> {
    const entry = lastModelRef(ctx);
    if (entry?.ref === undefined) {
      this.publish(undefined); // the session follows an exact model, or none was chosen by reference
    } else {
      const outcome = await this.apply(ctx, entry.ref, entry.resolved);
      if (!outcome.ok) {
        ctx.ui.notify(`model ${entry.ref}: ${outcome.message}; the session keeps ${entry.resolved ?? "its model"}`, "warning");
      } else if (outcome.resolved !== entry.resolved) {
        ctx.ui.notify(`${entry.ref}: ${entry.resolved ?? "?"} → ${outcome.resolved}`, "info");
      } else {
        // the same model as before
      }
    }
  }

  /**
   * A pattern as the default model keeps it: a family's reference the session follows, or an exact
   * model it takes as it is (`provider/id[:level]`).
   */
  async select(ctx: ExtensionContext, pattern: string): Promise<ModelRefOutcome> {
    const { base } = splitThinking(pattern);
    const resolved = resolveModelRef(base, catalog(ctx));
    if (resolved.ok && !resolved.family) {
      return this.selectExact(ctx, resolved.model.provider, resolved.model.id, splitThinking(pattern).thinking);
    } else {
      return this.apply(ctx, pattern); // a family's reference (or one that names nothing: its message)
    }
  }

  /** An exact model chosen with its thinking level: the session follows no reference. */
  async selectExact(ctx: ExtensionContext, provider: string, id: string, thinking: ThinkingSuffix | undefined): Promise<ModelRefOutcome> {
    const model = ctx.modelRegistry.find(provider, id);
    if (model === undefined) {
      return { ok: false, message: `${provider}/${id} is not in the model registry` };
    } else {
      const changed = ctx.model?.provider !== model.provider || ctx.model?.id !== model.id;
      this.selecting = true;
      try {
        if (changed && !(await this.pi.setModel(model))) {
          return { ok: false, message: `${provider}/${id} has no configured credentials (/login)` };
        } else {
          this.setThinking(thinking);
        }
      } finally {
        this.selecting = false;
      }
      if (lastModelRef(ctx)?.ref !== undefined) {
        this.pi.appendEntry<ModelRefEntry>(MODEL_REF_ENTRY, writeEntry(ENTRY_TYPES.modelRef, {}));
      } else {
        // it followed none
      }
      this.publish(undefined);
      return { ok: true, resolved: `${provider}/${id}`, changed };
    }
  }

  /**
   * The thinking level changed by other means (Shift+Tab, a client's choice): the reference the
   * session follows takes it, so it is what the session resolves again. Returns the new reference.
   */
  thinkingSelected(ctx: ExtensionContext, level: string): string | undefined {
    const entry = lastModelRef(ctx);
    if (this.selecting || entry?.ref === undefined) {
      return undefined; // the reference's own choice, or no reference to follow
    } else {
      const ref = joinThinking(splitThinking(entry.ref).base, level);
      if (ref !== entry.ref) {
        this.pi.appendEntry<ModelRefEntry>(MODEL_REF_ENTRY, writeEntry(ENTRY_TYPES.modelRef, { ref, ...(entry.resolved !== undefined ? { resolved: entry.resolved } : {}) }));
        this.publish({ ref, resolved: entry.resolved ?? "" });
        return ref;
      } else {
        return undefined; // the reference names it already
      }
    }
  }

  /** A model chosen by other means (an exact id): the session stops following its reference. */
  selected(ctx: ExtensionContext): void {
    if (!this.selecting && lastModelRef(ctx)?.ref !== undefined) {
      this.pi.appendEntry<ModelRefEntry>(MODEL_REF_ENTRY, writeEntry(ENTRY_TYPES.modelRef, {}));
      this.publish(undefined);
    } else {
      // the reference's own choice, or no reference to drop
    }
  }
}
