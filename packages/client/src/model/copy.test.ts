// A client's copy of a hub's value: within a connection the newer number wins whichever came last;
// a new connection's first value is taken whatever its number; a value without numbers is taken.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Copy } from "./copy.ts";

type Value = { seq?: number; name: string };

function copy(): Copy<Value> {
  return new Copy<Value>((value) => value.seq);
}

test("an answer older than the event before it takes nothing back; the same number again is taken", () => {
  assert.equal(copy().value, undefined, "nothing told yet");
  const made = copy();
  assert.equal(made.take({ seq: 5, name: "event" }), true);
  assert.equal(made.take({ seq: 4, name: "late answer" }), false);
  assert.equal(made.value?.name, "event");
  assert.equal(made.take({ seq: 5, name: "the answer of the same change" }), true);
  assert.equal(made.take({ seq: 6, name: "next" }), true);
  assert.equal(made.value?.name, "next");
});

test("a hub started anew counts from the beginning: a new connection's first value is taken, then the numbers decide again", () => {
  const made = copy();
  made.take({ seq: 50, name: "before" });
  made.begin();
  assert.equal(made.value?.name, "before", "kept until the hub tells");
  assert.equal(made.take({ seq: 7, name: "after the restart" }), true);
  assert.equal(made.take({ seq: 6, name: "older" }), false);
  assert.equal(made.value?.name, "after the restart");
});

test("a hub of an earlier version numbers nothing: each value is taken", () => {
  const made = copy();
  made.take({ name: "first" });
  assert.equal(made.take({ name: "second" }), true);
  assert.equal(made.value?.name, "second");
});
