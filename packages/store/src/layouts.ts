// A store's layout on this machine's disk (protocol/layouts/sequence.ts): its record read under the
// store's lock, each step after it applied, the number written after each, so a step cut short runs
// again. A record that does not decode is set aside and reported as every document's (the steps
// after its last good copy, or all, run again: each is idempotent); one of a newer format, or of a
// newer layout, refused.

import { problemText, type DocumentDef, type DocumentProblem } from "#protocol/documents/document.ts";
import type { HOME } from "#protocol/documents/kinds.ts";
import { LayoutTooNew, stepNote, stepsAfter, type LayoutDeclaration, type LayoutNote, type LayoutSteps, type StepOutcome } from "#protocol/layouts/sequence.ts";
import { DocumentFile } from "./document-file.ts";
import { withFileLock } from "./lock.ts";

export type MigrateStore<N extends string> = {
  layout: LayoutDeclaration<N>;
  /** The store, as a refusal names it. */
  path: string;
  /** Its record: a document of a layout's shape (`home`, `store-layout`) and its file. */
  record: { def: DocumentDef<(typeof HOME)["schema"]>; file: string };
  /** The lock its openings take (several processes open a store). */
  lock: string;
  steps: LayoutSteps<N, StepOutcome>;
  report: (problem: DocumentProblem) => void;
  /** Each step applied, as the log tells it. */
  note: (note: LayoutNote) => void;
};

/** Brings a store to this harness's layout; LayoutTooNew for one this harness does not open. */
export function migrateStore<N extends string>(options: MigrateStore<N>): void {
  const { layout, path, steps } = options;
  withFileLock(options.lock, () => {
    let newer: DocumentProblem | undefined;
    const file = new DocumentFile(options.record.def, options.record.file, {
      report: (problem) => {
        if (problem.problem === "newer") {
          newer = problem;
        } else {
          options.report(problem);
        }
      },
    });
    const recorded = file.read().layout;
    if (newer !== undefined) {
      throw new LayoutTooNew(`${path}: ${problemText(newer)}`);
    } else {
      for (const step of stepsAfter(layout, recorded, path)) {
        const outcome = steps[step.name]();
        file.write({ layout: step.number });
        options.note(stepNote(layout, step, outcome));
      }
    }
  });
}
