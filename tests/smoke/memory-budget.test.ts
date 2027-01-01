// The memory a hub and a window need does not grow with sessions, on the product (HARNESS_BUNDLE's
// bin/harness, skipped without it), on a stand like the operator's: a home of about 300 MB of
// sessions no tab shows (the window copies them all into its store in the background) and six
// tabs of long tool outputs, each with a dozen images, one with tens of Mermaid diagrams, in a kitty
// terminal (images and diagrams drawn as pictures). The window goes through every tab from its start
// to its end — pages down, the outputs expanded, a search's jump, the end again. After each tab, the
// window — its thread, its store's thread and its diagrams' thread — keeps in use (after a
// collection) no more than its budget, and the hub it holds no more than its own: a window of each
// shown session, not its text, its images or its diagrams. The longest pause of the window's thread
// is printed, never judged (a clock's). A window with a task of a million lines open keeps within the
// same budget: it holds the lines in sight and their margins, read one screen at a time.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { readLogs } from "#hub/log-files.ts";
import { ProductTui, type MemoryUse } from "#testkit/drivers/product.ts";
import { generateSession, type GeneratedSession } from "#testkit/fixtures/sessions.ts";
import { createStandHome, type StandHome } from "#testkit/stand/stand.ts";
import { openTabs } from "#testkit/stand/workspace.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

const MB = 1024 * 1024;

// Budgets of heap in use after a collection. Measured on 2026-12-29 with every session held whole
// (50-decisions F1): a window 1 006 MB (894 MB of it strings), its hub 1 010 MB after serving every
// branch — about 100 MB of structure each; on 2026-12-30 a window of the operator's held 1.6 GB of
// heap, 1.2 GB of it the view's blocks. The window's budget is its three threads' together.
const HUB_BUDGET = 150 * MB;
const WINDOW_BUDGET = 250 * MB;

/** The sessions no tab shows: 100 of 100 turns with a tool's output of ~29 KB each, ~300 MB. */
const SESSIONS = 100;
const TURNS = 100;
const OUTPUT_BYTES = 29 * 1024;

/** The tabs: long outputs and a dozen images of 320×240 each (as heavy as screenshots); the first long, the last with diagrams. */
const TABS: { turns: number; diagrams: number }[] = [
  { turns: 1_000, diagrams: 0 },
  { turns: 200, diagrams: 0 },
  { turns: 200, diagrams: 0 },
  { turns: 200, diagrams: 0 },
  { turns: 200, diagrams: 0 },
  { turns: 200, diagrams: 30 },
];
const IMAGES = { count: 12, width: 320, height: 240 };

/** The lines of the task whose output a window opens. */
const TASK_LINES = 1_000_000;

/** Pages up through a tab's outputs expanded. */
const EXPANDED_PAGES = 20;

describe("a memory budget", { skip }, () => {
  const homes: StandHome[] = [];
  const tuis: ProductTui[] = [];
  after(async () => {
    for (const tui of tuis) {
      await tui.stop();
    }
    for (const home of homes) {
      if (process.env.HARNESS_KEEP_HOMES === "1") {
        process.stderr.write(`kept: ${home.root}\n`);
      } else {
        home.remove();
      }
    }
  });

  test("the hub and a window hold a window of sessions, not their text, images or diagrams", async (t) => {
    const home = createStandHome();
    homes.push(home);

    // the stand's sessions: the background first, the tabs last (the most recent), in the workspace
    const generated: GeneratedSession[] = [];
    for (let index = 0; index < SESSIONS; index += 1) {
      generated.push(generateSession(home, { label: `bulk${index}`, turns: TURNS, outputBytes: OUTPUT_BYTES, seed: index + 1 }));
    }
    const tabs = TABS.map((shape, index) => ({
      label: `t${index + 1}`,
      turns: shape.turns,
      session: generateSession(home, { label: `t${index + 1}`, name: `tab ${index + 1}`, turns: shape.turns, outputBytes: OUTPUT_BYTES, seed: 1_000 + index, images: IMAGES, diagrams: shape.diagrams }),
    }));
    generated.push(...tabs.map((tab) => tab.session));
    openTabs(
      home,
      tabs.map((tab) => tab.session),
    );
    const bytes = generated.reduce((sum, session) => sum + session.bytes, 0);
    assert.ok(bytes >= 340 * MB, `the sessions hold ${Math.round(bytes / MB)} MB`);

    // the first tab shown, every session copied into the window's store by its reading ahead
    const first = tabs[0];
    assert.ok(first !== undefined);
    const tui = await ProductTui.start({ bundle: bundle ?? "", home, args: ["--session", first.session.id], rows: 60, memoryProbe: true, kittyGraphics: true });
    tuis.push(tui);
    await tui.waitForText((text) => text.includes(`${first.label} answer ${first.turns - 1}:`));
    const settled = (): { at: string; sessions: number }[] =>
      readLogs(home.layout.log, { sources: ["tui"] })
        .filter((record) => record.event === "reading_settled" && record.pid === tui.pid)
        .map((record) => ({ at: record.at, sessions: typeof record.sessions === "number" ? record.sessions : 0 }));
    const copied = (): number => settled().reduce((sum, stretch) => sum + stretch.sessions, 0);
    await until(() => copied() >= generated.length, `every session made whole in the window's store (${copied()} of ${generated.length})`);
    await tui.settle();
    const settledAt = settled().at(-1)?.at ?? "";
    const loaded = await tui.memory();
    report(t, "after reading ahead", loaded);

    // what held the hub back while it indexed the files and served them: seen, not judged (a clock's)
    const stalls = readLogs(home.layout.log, { sources: ["hub"] }).filter((record) => record.event === "loop_stall" && record.at <= settledAt);
    const longest = stalls.reduce((most, record) => Math.max(most, typeof record.ms === "number" ? record.ms : 0), 0);
    t.diagnostic(`the hub's longest loop_stall until reading ahead settled: ${longest} ms (${stalls.length} stalls)`);
    within(loaded, "after reading ahead");

    // every tab from its start to its end: every part of it passes through the window
    let query = "";
    for (const [index, tab] of tabs.entries()) {
      if (index > 0) {
        await tui.act("tabs.next");
      } else {
        // the first is shown
      }
      const last = `${tab.label} answer ${tab.turns - 1}:`;
      await tui.waitForText((text) => text.includes(last));

      // from its start, a page at a time, to its end
      await tui.key("ctrl+home");
      await tui.waitForText((text) => text.includes(`${tab.label} question 0:`));
      let pages = 0;
      while (!tui.text().includes(last)) {
        assert.ok(pages < tab.turns * 20, `${pages} pages down and the end not in sight:\n${tui.text()}`);
        await tui.key("pageDown");
        pages += 1;
      }

      // its outputs expanded, pages up through them, folded again
      await tui.act("tools.expand");
      for (let page = 0; page < EXPANDED_PAGES; page += 1) {
        await tui.key("pageUp");
      }
      await tui.act("tools.expand");

      // a search's jump to the middle, then the end again
      const middle = `${tab.label} question ${Math.floor(tab.turns / 2)}:`;
      await tui.act("transcript.search");
      // the search keeps its last query: erased first
      for (let erased = 0; erased < query.length; erased += 1) {
        await tui.key("backspace");
      }
      query = middle;
      await tui.type(middle);
      await tui.waitForText((text) => text.includes("1 of 1"));
      await tui.key("escape");
      await tui.key("ctrl+end");
      await tui.waitForText((text) => text.includes(last));

      const walked = await tui.memory();
      report(t, `after ${tab.label} (${pages} pages down)`, walked);
      within(walked, `after ${tab.label}`);
    }

    // its images and diagrams went to the terminal as kitty's pictures, drawn by the diagrams' thread
    assert.ok(tui.ansi.includes("\x1b_G"), "images sent by the kitty graphics protocol");
    const end = await tui.memory();
    assert.ok(end.threads.store !== undefined && end.threads.diagrams !== undefined, `the window's threads measured: ${JSON.stringify(end.threads)}`);

    // the window's longest pause over the whole walk: seen, not judged (a clock's)
    const paused = readLogs(home.layout.log, { sources: ["tui"] }).filter((record) => record.event === "loop_stall" && record.pid === tui.pid);
    const pause = paused.reduce((most, record) => Math.max(most, typeof record.ms === "number" ? record.ms : 0), 0);
    t.diagnostic(paused.length > 0 ? `the window's longest pause: ${pause} ms (${paused.length} pauses over 100 ms)` : "the window's longest pause: none over 100 ms");
  });

  test("a window with a task of a million lines open holds a window of its lines: its first screen in one read, its start and its end one more each", async (t) => {
    const home = createStandHome();
    homes.push(home);
    const session = generateSession(home, { label: "big", name: "big output", turns: 2, outputBytes: 0, seed: 7, task: { lines: TASK_LINES } });
    openTabs(home, [session]);
    const tui = await ProductTui.start({ bundle: bundle ?? "", home, args: ["--session", session.id], rows: 60, memoryProbe: true });
    tuis.push(tui);
    await tui.waitForText((text) => text.includes("big answer 1:") && /make check\s+0│/.test(text));
    await tui.settle();
    const reads = (): number => readLogs(home.layout.log, { sources: ["hub"] }).filter((record) => record.event === "op" && record.op === "output_lines").length;

    // the task's view: its end, in one read
    await tui.act("items.next");
    await tui.waitForText((text) => text.includes(`big line ${TASK_LINES}:`));
    await tui.settle();
    assert.equal(reads(), 1, "the first screen in one read");
    const opened = await tui.memory();
    report(t, "the task's output open at its end", opened);
    within(opened, "the task's output open");

    // its start, its end again: one read each
    await tui.key("ctrl+home");
    await tui.waitForText((text) => /big line 1:/.test(text));
    await tui.settle();
    assert.equal(reads(), 2, "its start in one read");
    await tui.key("ctrl+end");
    await tui.waitForText((text) => text.includes(`big line ${TASK_LINES}:`));
    await tui.settle();
    assert.equal(reads(), 3, "its end in one read");
    const walked = await tui.memory();
    report(t, "after the task's start and end", walked);
    within(walked, "after the task's start and end");
  });
});

/** The window's threads' heaps together: what its budget holds. */
function windowHeap(use: MemoryUse): number {
  return use.window + Object.values(use.threads).reduce((sum, heap) => sum + heap, 0);
}

function report(t: { diagnostic: (message: string) => void }, when: string, use: MemoryUse): void {
  const threads = Object.entries(use.threads)
    .map(([name, heap]) => `${name} ${Math.round(heap / MB)} MB`)
    .join(", ");
  t.diagnostic(`${when}: the window ${Math.round(windowHeap(use) / MB)} MB of heap in use (its thread ${Math.round(use.window / MB)} MB, ${threads}), the hub ${Math.round(use.hub / MB)} MB; the process's resident set ${Math.round(use.rss / MB)} MB`);
}

function within(use: MemoryUse, when: string): void {
  assert.ok(use.hub <= HUB_BUDGET, `${when}: the hub keeps ${Math.round(use.hub / MB)} MB in use, its budget ${HUB_BUDGET / MB} MB`);
  assert.ok(windowHeap(use) <= WINDOW_BUDGET, `${when}: the window keeps ${Math.round(windowHeap(use) / MB)} MB in use, its budget ${WINDOW_BUDGET / MB} MB`);
}
