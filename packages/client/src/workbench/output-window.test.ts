// The window of a task's output (output-window.ts): opened at its end by one read; the end read on
// only when the task tells more lines and the view follows it; a view scrolled up reads nothing
// until it nears the edge of what is held, then one read around it; the start one read; the same
// read never sent twice in a row; a window let go reads nothing and drops an answer on its way; the
// rows — the gaps of the lines not held, a file's row before its lines, a line's channel.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubOps, OutputLine } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { OUTPUT_MARGIN, OutputWindow, outputText, type OutputRow } from "./output-window.ts";

type Args = HubOps["output_lines"]["args"];

const quiet = (): Logger => new Logger("tui", () => undefined);

/** A command's output as a hub answers it: lines 1…count, all shown. */
function hub(count: number): { lines: OutputLine[]; asked: Args[]; request: (args: Args) => Promise<HubOps["output_lines"]["result"]> } {
  const lines: OutputLine[] = [];
  const grow = (to: number): void => {
    for (let n = lines.length + 1; n <= to; n += 1) {
      lines.push({ n, ms: n, channel: "stdout", text: `line ${n}` });
    }
  };
  grow(count);
  const asked: Args[] = [];
  return {
    lines,
    asked,
    request: async (args) => {
      asked.push(args);
      const end = lines.length + 1;
      if (args.from === "end") {
        const from = Math.max(1, end - args.count);
        return { lines: lines.slice(from - 1), from, to: end, end, total: lines.length };
      } else {
        const start = Math.max(1, args.from - (args.before ?? 0));
        const to = Math.min(end, args.from + args.count);
        return { lines: lines.slice(start - 1, to - 1), from: start, to, end, total: lines.length };
      }
    },
  };
}

function open(count: number) {
  const source = hub(count);
  let changes = 0;
  const window = new OutputWindow({ key: "h/s/t1", hub: "h", session: "s", ref: "t1", request: source.request, changed: () => (changes += 1), log: quiet });
  const step = async (): Promise<boolean> => {
    const [job] = window.urgent();
    if (job === undefined) {
      return false;
    } else {
      await job.step();
      return true;
    }
  };
  return { window, source, step, changes: () => changes };
}

const lineRows = (rows: readonly OutputRow[]): Extract<OutputRow, { kind: "line" }>[] => rows.filter((row): row is Extract<OutputRow, { kind: "line" }> => row.kind === "line");
const gaps = (rows: readonly OutputRow[]): string[] => rows.filter((row) => row.kind === "gap").map((row) => (row.kind === "gap" ? `${row.key} ${row.from}-${row.to} (${row.lines})` : ""));

test("opened at its end by one read: the last lines and a gap of those above; nothing read again", async () => {
  const { window, source, step } = open(10_000);
  assert.equal(window.view().loading, true);
  window.tell(10_000);
  assert.equal(await step(), true);
  assert.deepEqual(source.asked, [{ session: "s", ref: "t1", from: "end", count: 100 + OUTPUT_MARGIN }]);
  const view = window.view();
  assert.equal(view.loading, false);
  assert.equal(lineRows(view.rows).at(-1)?.text, "line 10000");
  assert.deepEqual(gaps(view.rows), ["above 1-9601 (9600)"]);
  // the view tells what it shows, at the end: nothing to read
  window.see({ from: 9960, to: 10_000, following: true });
  assert.equal(await step(), false);
  assert.equal(source.asked.length, 1);
});

test("the end is read on when the task tells more lines while the view follows it; scrolled up, it is not, the gap below grows", async () => {
  const { window, source, step } = open(500);
  window.tell(500);
  await step();
  window.see({ from: 461, to: 500, following: true });
  assert.equal(await step(), false, "nothing new");
  for (let n = 501; n <= 520; n += 1) {
    source.lines.push({ n, ms: n, channel: n === 520 ? "stderr" : "stdout", text: `line ${n}` });
  }
  window.tell(520);
  assert.equal(await step(), true);
  assert.deepEqual(source.asked.at(-1), { session: "s", ref: "t1", from: 501, count: 40 + OUTPUT_MARGIN });
  const rows = lineRows(window.view().rows);
  assert.deepEqual([rows.at(-1)?.text, rows.at(-1)?.channel], ["line 520", "stderr"]);
  assert.equal(rows.length, 40 + OUTPUT_MARGIN, "a screen and the margin above it");
  // scrolled up: more lines told read nothing, the gap below stands for them
  window.see({ from: 300, to: 339, following: false });
  source.lines.push({ n: 521, ms: 521, channel: "stdout", text: "line 521" });
  window.tell(521);
  assert.equal(await step(), false);
  assert.deepEqual(gaps(window.view().rows).at(-1), "below 521-522 (1)");
});

test("a view scrolled near the edge of what is held, or to the start, reads once around it; the same read is never sent twice", async () => {
  const { window, source, step } = open(100_000);
  window.tell(100_000);
  await step();
  window.see({ from: 50_000, to: 50_039, following: false });
  assert.equal(await step(), true);
  assert.deepEqual(source.asked.at(-1), { session: "s", ref: "t1", from: 50_000, count: 40 + OUTPUT_MARGIN, before: OUTPUT_MARGIN });
  assert.deepEqual(gaps(window.view().rows), ["above 1-49700 (49699)", "below 50340-100001 (49661)"]);
  assert.equal(await step(), false, "what is in sight has its margins");
  window.see({ from: 1, to: 40, following: false });
  assert.equal(await step(), true);
  assert.equal(lineRows(window.view().rows)[0]?.text, "line 1");
  assert.deepEqual(gaps(window.view().rows), ["below 341-100001 (99660)"]);
  assert.equal(await step(), false, "at the start: nothing above to read");
});

test("a window let go reads nothing, and an answer on its way is dropped", async () => {
  const { window, changes } = open(10);
  const [job] = window.urgent();
  assert.ok(job !== undefined);
  const reading = job.step();
  window.release();
  await reading;
  assert.deepEqual(window.urgent(), []);
  assert.equal(changes(), 0);
});

test("a file's lines after the row naming its file; a failed read shown as such", async () => {
  const lines: OutputLine[] = [
    { n: 1, ms: 0, channel: "stdout", text: "start" },
    { n: 2, ms: 5, channel: "file", path: "out.txt", text: "a" },
    { n: 3, ms: 6, channel: "file", path: "out.txt", text: "b" },
    { n: 4, ms: 7, channel: "file", path: "err.txt", text: "c" },
  ];
  const window = new OutputWindow({ key: "k", hub: "h", session: "s", ref: "t1", request: async () => ({ lines, from: 1, to: 5, end: 5, total: 4 }), changed: () => undefined, log: quiet });
  await window.urgent()[0]?.step();
  assert.equal(outputText(window.view()), ["+00:00:00.000 start", "+00:00:00.005 → out.txt", "+00:00:00.005 a", "+00:00:00.006 b", "+00:00:00.007 → err.txt", "+00:00:00.007 c"].join("\n"));
  const failing = new OutputWindow({ key: "k", hub: "h", session: "s", ref: "t1", request: async () => Promise.reject(new Error("t1: its output is not kept")), changed: () => undefined, log: quiet });
  await failing.urgent()[0]?.step();
  assert.deepEqual([failing.view().loading, failing.view().error], [false, "t1: its output is not kept"]);
  assert.deepEqual(failing.urgent(), [], "not asked again until something changes");
});
