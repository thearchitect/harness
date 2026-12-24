// The run's matrix: every case × model × instruction set × language × repeat is a cell, and the cells run in an
// order shuffled by the run's seed, so a slow hour or a provider's bad minute does not fall on one
// column of the comparison. The same seed gives the same order: a run resumed goes on in it.

export type Cell = {
  /** The cell's directory name in the run: stable, readable, unique in the run. */
  id: string;
  caseId: string;
  /** A model reference with its thinking level (`anthropic/claude-opus-5-5:medium`). */
  model: string;
  /** An instruction set: one of CURRENT_SETS. */
  set: string;
  /** The language the operator's messages are in (the case's `turns.<language>`). */
  language: string;
  repeat: number;
};

export type MatrixSpec = { cases: string[]; models: string[]; sets: string[]; languages: string[]; repeats: number; seed: number };

/** A model reference as a part of a directory name. */
function slug(text: string): string {
  return text.replace(/[^a-zA-Z0-9.-]+/g, "_");
}

/** mulberry32: a small generator, the same numbers for the same seed on every machine. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The matrix's cells in the seed's order. */
export function cells(spec: MatrixSpec): Cell[] {
  if (spec.repeats < 1 || !Number.isInteger(spec.repeats)) {
    throw new Error(`repeats: a whole number from 1, not ${spec.repeats}`);
  } else {
    const all = spec.cases.flatMap((caseId) =>
      spec.models.flatMap((model) =>
        spec.sets.flatMap((set) =>
          spec.languages.flatMap((language) =>
            Array.from({ length: spec.repeats }, (_, index) => ({ id: `${caseId}--${slug(model)}--${slug(set)}--${language}--r${index + 1}`, caseId, model, set, language, repeat: index + 1 })),
          ),
        ),
      ),
    );
    const random = generator(spec.seed);
    for (let index = all.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [all[index], all[other]] = [all[other] as Cell, all[index] as Cell];
    }
    return all;
  }
}
