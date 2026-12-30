// The tests a run skipped for an environment it lacks: a reporter of node's test runner, beside the
// runner's own (nix/check.sh, harness-test). Tests skip themselves without a bundle ("HARNESS_BUNDLE
// is not set", "needs a bundle: HARNESS_BUNDLE=…") or without the app's web build (drivers/web.ts),
// and a run of only such tests ends green having checked nothing: at the run's end this says how
// many there were, one line for each variable. It decides nothing: a skip is no failure, and the
// verdict stays the runner's.

import type { TestEvent } from "node:test/reporters";

/** The environments whose absence a test's skip names, by the variable that names it, in this order. */
const MISSING = [
  { variable: "HARNESS_BUNDLE", what: "no bundle" },
  { variable: "HARNESS_APP_WEB", what: "no web build" },
] as const;

/** The variable a skip's reason names, of those above. */
function missingOf(reason: string | boolean | undefined): (typeof MISSING)[number] | undefined {
  if (typeof reason === "string") {
    return MISSING.find((missing) => reason.includes(missing.variable));
  } else {
    return undefined; // no skip, or one without a reason
  }
}

/** The run's lines: `<N> tests skipped: no bundle (HARNESS_BUNDLE)`, for every variable some test skipped for. */
export function skipLines(counts: ReadonlyMap<string, number>): string[] {
  return MISSING.flatMap((missing) => {
    const count = counts.get(missing.variable) ?? 0;
    return count > 0 ? [`${count} tests skipped: ${missing.what} (${missing.variable})\n`] : [];
  });
}

/**
 * The reporter: every skipped test (a skipped suite is one) counted by the variable its reason
 * names; the lines at the run's summary, the last event (its own, without a file).
 */
export default async function* skips(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const counts = new Map<string, number>();
  for await (const event of source) {
    switch (event.type) {
      case "test:pass":
      case "test:fail": {
        const missing = missingOf(event.data.skip);
        if (missing !== undefined) {
          counts.set(missing.variable, (counts.get(missing.variable) ?? 0) + 1);
        } else {
          // ran, or skipped for another reason (a platform's)
        }
        break;
      }
      case "test:summary":
        if (event.data.file === undefined) {
          yield* skipLines(counts);
        } else {
          // a file's summary: the run goes on
        }
        break;
      default:
        break; // nothing of a skip
    }
  }
}
