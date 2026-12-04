// The layout of the user's harness directory, counted (~/.harness/home.json, the `home` document):
// what moves between directories when the layout changes. Each layout's step moves what it moves
// (renames, under the home's lock) and is followed by the new layout written, so a step cut short
// runs again. A home in a newer layout, or whose file is of a newer format, is not opened: its files
// may be where this harness does not look.

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { problemText, type DocumentProblem } from "#protocol/documents/document.ts";
import { HOME } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "./document-file.ts";
import { withFileLock } from "./lock.ts";

/** The steps between layouts, by the layout each makes: 1 is the layout harness made before it was counted (nothing moves). */
export const LAYOUT_STEPS: Record<number, (home: string) => void> = {
  1: () => undefined,
};

/** This harness's layout: its last step's. */
export const LAYOUT = Math.max(...Object.keys(LAYOUT_STEPS).map(Number));

/** A home this harness does not open. */
export class HomeTooNew extends Error {}

/**
 * Brings the home to this harness's layout: each step after its layout run, the layout written. A
 * home without its file is in layout 0 when it holds anything (made before the layout was counted),
 * else in this one.
 */
export function migrateHome(home: string, report: (problem: DocumentProblem) => void): void {
  const path = join(home, "home.json");
  mkdirSync(layoutOf(home).run, { recursive: true, mode: 0o700 });
  withFileLock(join(layoutOf(home).run, "home.lock"), () => {
    let newer: DocumentProblem | undefined;
    const file = new DocumentFile(HOME, path, {
      report: (problem) => {
        if (problem.problem === "newer") {
          newer = problem;
        } else {
          report(problem);
        }
      },
    });
    const fresh = !existsSync(path) && readdirSync(home).every((name) => [".gitignore", "run"].includes(name));
    const { layout } = fresh ? { layout: LAYOUT } : file.read();
    if (newer !== undefined) {
      throw new HomeTooNew(`${home}: ${problemText(newer)}`);
    } else if (layout > LAYOUT) {
      throw new HomeTooNew(`${home} is in layout ${layout}, this harness's is ${LAYOUT}: update harness`);
    } else if (layout === LAYOUT && existsSync(path)) {
      return; // in this layout
    } else {
      for (let next = layout + 1; next <= LAYOUT; next += 1) {
        (LAYOUT_STEPS[next] as (home: string) => void)(home);
        file.write({ layout: next });
      }
      if (layout === LAYOUT) {
        file.write({ layout }); // a fresh home: its layout recorded
      } else {
        // written with its last step
      }
    }
  });
}
