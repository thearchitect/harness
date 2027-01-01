// The main area's scroll view: a new height the layout gives draws what it shows again, the
// transcript (its model places it) and any other component alike — a task's terminal cuts itself to
// the height it is given.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MainScroll, MainSlot } from "./main-area.ts";
import { until } from "#testkit/wait.ts";

test("a new height draws what is shown again, with or without its model; the same height does not", async () => {
  const slot = new MainSlot();
  slot.show({ render: () => ["a", "b", "c"], invalidate: () => undefined });
  let redraws = 0;
  const scroll = new MainScroll(slot, () => undefined, () => {
    redraws += 1;
  });

  scroll.updateLayout(3, 10, () => undefined);
  await until(() => redraws === 1, "the first height drawn again");
  // the same height asks for nothing: the redraws come in order, one per new height (a second would pass 2)
  scroll.updateLayout(3, 10, () => undefined);
  scroll.updateLayout(3, 6, () => undefined);
  await until(() => redraws === 2, "the new height drawn again, and nothing for the same one");
  assert.equal(redraws, 2);

  scroll.driver = { scrollBy: () => 0, scrollTo: () => undefined, jump: () => undefined, topFor: () => 0 };
  scroll.updateLayout(3, 8, () => undefined);
  await until(() => redraws === 3, "with its model: drawn again too");
});
