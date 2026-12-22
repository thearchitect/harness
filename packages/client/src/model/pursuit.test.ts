// What a model wants is attempted once on one ground, however often the model says it wants it — its
// failure's own notice changes the model too; on another ground, or wanted anew, again.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Pursuit } from "./pursuit.ts";

const settle = () => new Promise<void>((done) => setImmediate(done));

test("an attempt that fails and changes the model is made once: no loop", async () => {
  const pursuit = new Pursuit();
  const ground = {};
  let attempts = 0;
  let changes = 0;
  // the model's reaction: it wants the same after each change, and the failure is such a change
  const changed = (): void => {
    changes += 1;
    assert.ok(changes < 100, "the failure feeds itself");
    pursuit.want([
      {
        key: "a",
        ground,
        attempt: async () => {
          attempts += 1;
          await settle();
          changed();
        },
      },
    ]);
  };
  changed();
  changed();
  await settle();
  await settle();
  changed();
  assert.equal(attempts, 1);
});

test("another ground, or wanted anew after a while: attempted again", () => {
  const pursuit = new Pursuit();
  const attempted: string[] = [];
  const want = (key: string, ground: string) => ({ key, ground, attempt: async () => attempted.push(`${key} on ${ground}`) });
  pursuit.want([want("a", "first"), want("b", "first")]);
  pursuit.want([want("a", "first"), want("b", "first")]);
  assert.deepEqual(attempted, ["a on first", "b on first"]);
  pursuit.want([want("a", "second"), want("b", "first")]);
  assert.deepEqual(attempted.slice(2), ["a on second"]);
  pursuit.want([want("a", "second")]);
  pursuit.want([want("a", "second"), want("b", "first")]);
  assert.deepEqual(attempted.slice(3), ["b on first"], "b was not wanted, then wanted again");
});
