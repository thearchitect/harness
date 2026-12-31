// The layout of a store harness keeps — the hub's (the home), a TUI's client store, a browser's, the
// phone app's: where its files lie, changed only by its numbered steps. A store records the number
// of the last step applied to it; opening it applies the steps after that number, forward, once,
// the number written after each; a step is idempotent (one cut short runs again). Steps are only
// added, never changed or removed (tests/fixtures/layouts.json); there is no step back. A store of a
// number this harness does not know is refused: its files may lie where this one does not look.
//
// The declarations (hub.ts, client.ts, web.ts, app.ts) name each step and what it does; their
// platforms implement them: packages/store for the hub and the client (node:fs), packages/app for
// the web and the app. Work made at every opening (directories, modes: store/home.ts prepareHome)
// is no step.

import { decode, encode } from "../documents/document.ts";
import { STORE_LAYOUT } from "../documents/kinds.ts";

export type LayoutStore = "hub" | "client" | "web" | "app";

/** One step: its number (from 1, without gaps), its name (never renamed), what it moves, removes or copies. */
export type LayoutStep<N extends string = string> = {
  number: number;
  name: N;
  does: string;
};

export type LayoutDeclaration<N extends string = string> = {
  store: LayoutStore;
  steps: readonly LayoutStep<N>[];
};

/** A declaration's steps' names. */
export type StepName<D> = D extends LayoutDeclaration<infer N> ? N : never;

/**
 * What a step did, for the log: undefined when it found nothing to do; its fields otherwise, with
 * `failed` when it gave up on what it may give up on (told as a warning, the step done).
 */
export type StepOutcome = (Record<string, unknown> & { failed?: string }) | undefined;

/** A platform's implementation of a declaration: a function for each of its steps, by name. */
export type LayoutSteps<N extends string, R> = { readonly [K in N]: () => R };

/** What opening a store's layout did: a record of its log. */
export type LayoutNote = {
  level: "info" | "warn";
  event: "layout_step" | "layout_record_invalid" | "layout_unrecorded";
  fields: Record<string, unknown>;
};

/** A store this harness does not open: of a newer layout, or its record of a newer format. */
export class LayoutTooNew extends Error {}

/** A declaration, checked: its steps numbered 1…N in order, their names unique. */
export function defineLayout<const N extends string>(store: LayoutStore, steps: readonly LayoutStep<N>[]): LayoutDeclaration<N> {
  steps.forEach((step, index) => {
    if (step.number !== index + 1) {
      throw new Error(`layout ${store}: step ${step.name} is numbered ${step.number}, its place is ${index + 1}`);
    } else if (steps.findIndex((other) => other.name === step.name) !== index) {
      throw new Error(`layout ${store}: step name ${step.name} is used twice`);
    } else {
      // in its place, named once
    }
  });
  return { store, steps };
}

/** The layout a store of this harness is in when opened: its last step's number. */
export function knownLayout(layout: LayoutDeclaration): number {
  return layout.steps.length;
}

/** The refusal of a store of a newer layout. */
export function newerLayoutText(path: string, found: number, known: number): string {
  return `${path} is laid out by a newer harness (layout ${found}, this one knows ${known}): update harness`;
}

/** The steps a store recorded at `recorded` still needs, in order; a newer one refused (LayoutTooNew). */
export function stepsAfter<N extends string>(layout: LayoutDeclaration<N>, recorded: number, path: string): readonly LayoutStep<N>[] {
  if (recorded > knownLayout(layout)) {
    throw new LayoutTooNew(newerLayoutText(path, recorded, knownLayout(layout)));
  } else {
    return layout.steps.filter((step) => step.number > recorded);
  }
}

/** A step applied, as its log tells it. */
export function stepNote(layout: LayoutDeclaration, step: LayoutStep, outcome: StepOutcome): LayoutNote {
  return {
    level: outcome?.failed !== undefined ? "warn" : "info",
    event: "layout_step",
    fields: { store: layout.store, step: step.number, name: step.name, ...(outcome ?? {}) },
  };
}

/**
 * The number a store's record (a `store-layout` document, parsed; undefined: none) holds: 0 without
 * one, 0 for one that does not decode (the steps run again: each is idempotent), told; a record of a
 * newer format refused.
 */
export function recordedLayout(raw: unknown, path: string): { layout: number; notes: LayoutNote[] } {
  if (raw === undefined) {
    return { layout: 0, notes: [] };
  } else {
    const decoded = decode(STORE_LAYOUT, raw);
    if (decoded.ok) {
      return { layout: decoded.value.layout, notes: [] };
    } else if (decoded.problem === "newer") {
      throw new LayoutTooNew(`${path}: ${decoded.detail}`);
    } else {
      return { layout: 0, notes: [{ level: "warn", event: "layout_record_invalid", fields: { path, detail: decoded.detail } }] };
    }
  }
}

/**
 * Brings a store kept by asynchronous means (a browser's, the app's) to this harness's layout: its
 * record read, each step after it applied and recorded. A step that throws stops it, unrecorded
 * (the next opening runs it again). `record` undefined: the store has no place for its number (the
 * steps run at every opening, each idempotent), told.
 */
export async function runLayoutSteps<N extends string>(options: {
  layout: LayoutDeclaration<N>;
  path: string;
  read: () => Promise<unknown>;
  record: ((value: Record<string, unknown>) => Promise<void>) | undefined;
  steps: LayoutSteps<N, Promise<StepOutcome>>;
}): Promise<LayoutNote[]> {
  const { layout, path, steps } = options;
  const recorded = recordedLayout(await options.read(), path);
  const notes = [...recorded.notes];
  const pending = stepsAfter(layout, recorded.layout, path);
  if (options.record === undefined && pending.length > 0) {
    notes.push({ level: "warn", event: "layout_unrecorded", fields: { store: layout.store, path } });
  } else {
    // its number kept, or nothing to do
  }
  for (const step of pending) {
    const outcome = await steps[step.name]();
    if (options.record !== undefined) {
      await options.record(encode(STORE_LAYOUT, { layout: step.number }));
    } else {
      // nowhere to keep it: told above
    }
    notes.push(stepNote(layout, step, outcome));
  }
  return notes;
}
