// The memory a hub and a window need does not grow with sessions, on the product (HARNESS_BUNDLE's
// bin/harness, skipped without it): a home of generated sessions of about 300 MB and one of 5 000
// entries; the window opens the long one, its hub serves every session to its loading ahead, the
// window copies them all into its store; then the long session is scrolled from its end to its
// start. After each, the window and the hub it holds keep in use (after a collection) no more than
// their budgets: a window of each shown session and the sessions' list, not their text.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { readLogs } from "#hub/log-files.ts";
import { ProductTui, type MemoryUse } from "#testkit/drivers/product.ts";
import { generateSession, type GeneratedSession } from "#testkit/fixtures/sessions.ts";
import { createStandHome, type StandHome } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

const MB = 1024 * 1024;

// Budgets of heap in use after a collection. Measured on 2026-12-29 with every session held whole
// (50-decisions F1): a window 1 006 MB (894 MB of it strings), its hub 1 010 MB after serving every
// branch — about 100 MB of structure each; what is left over that is texts that came back.
const HUB_BUDGET = 150 * MB;
const WINDOW_BUDGET = 250 * MB;

/** The generated sessions besides the long one: 100 of 100 turns with a tool's output of ~29 KB each, ~300 MB. */
const SESSIONS = 100;
const TURNS = 100;
const OUTPUT_BYTES = 29 * 1024;

/** The long session: 2 500 questions and answers, 5 000 entries. */
const LONG_TURNS = 2_500;

describe("a memory budget", { skip }, () => {
  const homes: StandHome[] = [];
  const tuis: ProductTui[] = [];
  after(async () => {
    for (const tui of tuis) {
      await tui.stop();
    }
    for (const home of homes) {
      home.remove();
    }
  });

  test("the hub and a window hold a window of sessions, not their text", async (t) => {
    const home = createStandHome();
    homes.push(home);

    // the stand's sessions: the bulk first, the long one last (the most recent)
    const generated: GeneratedSession[] = [];
    for (let index = 0; index < SESSIONS; index += 1) {
      generated.push(generateSession(home, { label: `bulk${index}`, turns: TURNS, outputBytes: OUTPUT_BYTES, seed: index + 1 }));
    }
    const long = generateSession(home, { label: "long", turns: LONG_TURNS, outputBytes: 0, seed: 0 });
    generated.push(long);
    const bytes = generated.reduce((sum, session) => sum + session.bytes, 0);
    assert.equal(long.entries, 5_000);
    assert.ok(bytes >= 290 * MB, `the sessions hold ${Math.round(bytes / MB)} MB`);

    // the long session opened, every other one copied into the window's store by its loading ahead
    const tui = await ProductTui.start({ bundle: bundle ?? "", home, args: ["--session", long.id], rows: 60, memoryProbe: true });
    tuis.push(tui);
    await tui.waitForText((text) => text.includes(`long answer ${LONG_TURNS - 1}:`));
    const passes = (): { at: string; sessions: number }[] =>
      readLogs(home.layout.log, { sources: ["tui"] })
        .filter((record) => record.event === "prefetch_pass")
        .map((record) => ({ at: record.at, sessions: typeof record.sessions === "number" ? record.sessions : 0 }));
    await until(() => passes().length > 0, "the window's first pass loading ahead");
    await tui.settle();
    const settledAt = passes().at(-1)?.at ?? "";
    const copied = passes().reduce((sum, pass) => sum + pass.sessions, 0);
    assert.ok(copied >= SESSIONS, `the passes loading ahead copied ${copied} sessions of ${generated.length}`);
    const loaded = await tui.memory();
    report(t, "after loading ahead", loaded);

    // what held the hub back while it indexed the files and served them: seen, not judged (a clock's)
    const stalls = readLogs(home.layout.log, { sources: ["hub"] }).filter((record) => record.event === "loop_stall" && record.at <= settledAt);
    const longest = stalls.reduce((most, record) => Math.max(most, typeof record.ms === "number" ? record.ms : 0), 0);
    t.diagnostic(`the hub's longest loop_stall until loading ahead settled: ${longest} ms (${stalls.length} stalls)`);
    within(loaded, "after loading ahead");

    // the long session from its end to its start, a page at a time: every part of it passes through the window
    let pages = 0;
    while (!tui.text().includes("long question 0:")) {
      assert.ok(pages < long.entries, `${pages} pages up and the start not in sight:\n${tui.text()}`);
      await tui.key("pageUp");
      pages += 1;
    }
    const scrolled = await tui.memory();
    report(t, `after ${pages} pages up to the start`, scrolled);
    within(scrolled, `after ${pages} pages up to the start`);
  });
});

function report(t: { diagnostic: (message: string) => void }, when: string, use: MemoryUse): void {
  t.diagnostic(`${when}: the window ${Math.round(use.window / MB)} MB, the hub ${Math.round(use.hub / MB)} MB of heap in use`);
}

function within(use: MemoryUse, when: string): void {
  assert.ok(use.hub <= HUB_BUDGET, `${when}: the hub keeps ${Math.round(use.hub / MB)} MB in use, its budget ${HUB_BUDGET / MB} MB`);
  assert.ok(use.window <= WINDOW_BUDGET, `${when}: the window keeps ${Math.round(use.window / MB)} MB in use, its budget ${WINDOW_BUDGET / MB} MB`);
}
