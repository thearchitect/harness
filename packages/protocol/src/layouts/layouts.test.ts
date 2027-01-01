// Every store's layout: its steps numbered from 1 without gaps, named once; the steps harness released
// (tests/fixtures/layouts.json) never changed or removed, only added after; a store applies the steps
// after its record, each recorded, and refuses a newer one with its text; a record that does not
// decode counts as none (told), a newer format refused; a step that throws leaves its record.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APP_LAYOUT } from "./app.ts";
import { CLIENT_LAYOUT } from "./client.ts";
import { HUB_LAYOUT } from "./hub.ts";
import { defineLayout, knownLayout, LayoutTooNew, newerLayoutText, runLayoutSteps, stepsAfter, type LayoutDeclaration, type StepOutcome } from "./sequence.ts";
import { WEB_LAYOUT } from "./web.ts";

const LAYOUTS: readonly LayoutDeclaration[] = [HUB_LAYOUT, CLIENT_LAYOUT, WEB_LAYOUT, APP_LAYOUT];

test("the steps harness released are kept as they were, in their places; new ones only after", () => {
  const released = JSON.parse(readFileSync(new URL("../../../../tests/fixtures/layouts.json", import.meta.url), "utf8")) as Record<string, [number, string][]>;
  assert.deepEqual(Object.keys(released).sort(), LAYOUTS.map((layout) => layout.store).sort(), "a fixture for every store");
  for (const layout of LAYOUTS) {
    const steps = layout.steps.map((step) => [step.number, step.name]);
    assert.deepEqual(steps.slice(0, released[layout.store]?.length), released[layout.store], `${layout.store}: a released step changed or removed`);
    assert.deepEqual(steps, released[layout.store], `${layout.store}: a new step is added to tests/fixtures/layouts.json with it`);
  }
});

test("a declaration's steps are numbered 1…N in order and named once", () => {
  assert.throws(() => defineLayout("web", [{ number: 2, name: "a", does: "" }]), /step a is numbered 2, its place is 1/);
  assert.throws(
    () =>
      defineLayout("web", [
        { number: 1, name: "a", does: "" },
        { number: 2, name: "a", does: "" },
      ]),
    /step name a is used twice/,
  );
  assert.equal(knownLayout(HUB_LAYOUT), 5);
});

test("the steps after a store's record; a newer store refused with its text", () => {
  assert.deepEqual(stepsAfter(HUB_LAYOUT, 0, "/h").map((step) => step.number), [1, 2, 3, 4, 5]);
  assert.deepEqual(stepsAfter(HUB_LAYOUT, 2, "/h").map((step) => step.number), [3, 4, 5]);
  assert.deepEqual(stepsAfter(HUB_LAYOUT, 5, "/h"), []);
  assert.throws(() => stepsAfter(HUB_LAYOUT, 6, "/h"), (error) => error instanceof LayoutTooNew && error.message === "/h is laid out by a newer harness (layout 6, this one knows 5): update harness");
  assert.equal(newerLayoutText("p", 7, 2), "p is laid out by a newer harness (layout 7, this one knows 2): update harness");
});

/** A store kept by asynchronous means, its record a value in memory. */
function storeOf(raw: unknown): { read: () => Promise<unknown>; record: (value: Record<string, unknown>) => Promise<void>; records: Record<string, unknown>[] } {
  const records: Record<string, unknown>[] = [];
  return {
    read: async () => (records.length > 0 ? records.at(-1) : raw),
    record: async (value) => void records.push(value),
    records,
  };
}

const TWO = defineLayout("app", [
  { number: 1, name: "first", does: "one" },
  { number: 2, name: "second", does: "two" },
]);

test("an asynchronous store: each step after its record applied and recorded, told; in its layout, nothing", async () => {
  const store = storeOf(undefined);
  const ran: string[] = [];
  const steps = {
    first: async (): Promise<StepOutcome> => {
      ran.push("first");
      return { removed: "x" };
    },
    second: async (): Promise<StepOutcome> => {
      ran.push("second");
      return { failed: "it would not" };
    },
  };
  const notes = await runLayoutSteps({ layout: TWO, path: "p", read: store.read, record: store.record, steps });
  assert.deepEqual(ran, ["first", "second"]);
  assert.deepEqual(store.records, [
    { version: 1, layout: 1 },
    { version: 1, layout: 2 },
  ]);
  assert.deepEqual(notes, [
    { level: "info", event: "layout_step", fields: { store: "app", step: 1, name: "first", removed: "x" } },
    { level: "warn", event: "layout_step", fields: { store: "app", step: 2, name: "second", failed: "it would not" } },
  ]);
  assert.deepEqual(await runLayoutSteps({ layout: TWO, path: "p", read: store.read, record: store.record, steps }), []);
  assert.deepEqual(ran, ["first", "second"]);
});

test("an asynchronous store: a step that throws leaves its record (run again next time); a record that does not decode counts as none, told; a newer one refused", async () => {
  const store = storeOf({ version: 1, layout: 1 });
  const throwing = { first: async (): Promise<StepOutcome> => undefined, second: async (): Promise<StepOutcome> => Promise.reject(new Error("no")) };
  await assert.rejects(runLayoutSteps({ layout: TWO, path: "p", read: store.read, record: store.record, steps: throwing }), /no/);
  assert.deepEqual(store.records, []);

  const broken = storeOf("not a record");
  const fine = { first: async (): Promise<StepOutcome> => undefined, second: async (): Promise<StepOutcome> => undefined };
  const notes = await runLayoutSteps({ layout: TWO, path: "p", read: broken.read, record: broken.record, steps: fine });
  assert.deepEqual(notes.map((note) => [note.level, note.event]), [["warn", "layout_record_invalid"], ["info", "layout_step"], ["info", "layout_step"]]);

  await assert.rejects(runLayoutSteps({ layout: TWO, path: "p", read: storeOf({ version: 1, layout: 3 }).read, record: async () => undefined, steps: fine }), (error) => error instanceof LayoutTooNew && error.message === "p is laid out by a newer harness (layout 3, this one knows 2): update harness");
  await assert.rejects(runLayoutSteps({ layout: TWO, path: "p", read: storeOf({ version: 2, layout: 1 }).read, record: async () => undefined, steps: fine }), (error) => error instanceof LayoutTooNew && /^p: format 2 is newer/.test(error.message));

  const unrecorded = await runLayoutSteps({ layout: TWO, path: "p", read: async () => undefined, record: undefined, steps: fine });
  assert.deepEqual(unrecorded.map((note) => note.event), ["layout_unrecorded", "layout_step", "layout_step"]);
});
