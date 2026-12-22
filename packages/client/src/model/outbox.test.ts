// The outbox: one write in flight, whatever waited meanwhile as the next one write, in order; a
// write the connection lost kept and sent again on resume; one the hub refused dropped and said.
// Answers are given by hand: nothing here waits for time.

import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestError } from "../connection.ts";
import { Outbox } from "./outbox.ts";

/** A hub by hand: each write waits until the test answers it. */
function hub() {
  const writes: { changes: string[]; answer: () => void; refuse: (error: unknown) => void }[] = [];
  const send = (changes: string[]) =>
    new Promise<void>((answer, refuse) => {
      writes.push({ changes, answer, refuse });
    });
  return { writes, send };
}

/** The promise callbacks of an answered write have run. */
const settle = () => new Promise<void>((done) => setImmediate(done));

test("one write in flight; what waits meanwhile goes as the next one write, in order", async () => {
  const { writes, send } = hub();
  const outbox = new Outbox<string>(send, () => assert.fail("nothing refused"));
  outbox.push("a");
  outbox.push("b");
  outbox.push("c");
  assert.deepEqual(
    writes.map((write) => write.changes),
    [["a"]],
    "the first alone",
  );
  assert.deepEqual(outbox.pending(), ["a", "b", "c"], "pending: on its way, then waiting");
  writes[0]?.answer();
  await settle();
  assert.deepEqual(
    writes.map((write) => write.changes),
    [["a"], ["b", "c"]],
    "the rest as one",
  );
  writes[1]?.answer();
  await settle();
  assert.deepEqual(outbox.pending(), []);
  assert.equal(writes.length, 2, "nothing more");
});

test("a write the connection lost is kept and goes again on resume, with what waited meanwhile", async () => {
  const { writes, send } = hub();
  const outbox = new Outbox<string>(send, () => assert.fail("nothing refused"));
  outbox.push("a");
  writes[0]?.refuse(new Error("closed"));
  await settle();
  outbox.push("b");
  assert.equal(writes.length, 1, "nothing sent while the connection is away");
  assert.deepEqual(outbox.pending(), ["a", "b"], "still shown");
  outbox.resume();
  assert.deepEqual(writes[1]?.changes, ["a", "b"], "again, in order");
  outbox.resume();
  assert.equal(writes.length, 2, "a resume with nothing lost sends nothing");
});

test("a write with no connection to send it over (it fails at once) waits, with what came after, and goes on resume", async () => {
  const { writes, send } = hub();
  let online = false;
  const outbox = new Outbox<string>(
    (changes) => {
      if (online) {
        return send(changes);
      } else {
        throw new Error("the hub is offline"); // as asking for a connection there is not does
      }
    },
    () => assert.fail("nothing was refused"),
  );
  outbox.push("a");
  outbox.push("b");
  await settle();
  assert.deepEqual(outbox.pending(), ["a", "b"], "shown meanwhile");
  online = true;
  outbox.resume();
  assert.deepEqual(writes[0]?.changes, ["a", "b"]);
  writes[0]?.answer();
  await settle();
  outbox.push("c");
  assert.deepEqual(writes[1]?.changes, ["c"], "and the next go as ever");
});

test("a write the hub refused is dropped and said once; the next goes on", async () => {
  const { writes, send } = hub();
  const refused: string[][] = [];
  let settled = 0;
  const outbox = new Outbox<string>(
    send,
    (_error, changes) => refused.push(changes),
    () => (settled += 1),
  );
  outbox.push("a");
  outbox.push("b");
  writes[0]?.refuse(new RequestError({ code: "forbidden", message: "no" }));
  await settle();
  assert.deepEqual(refused, [["a"]]);
  assert.deepEqual(outbox.pending(), ["b"], "the refused one gone from what is shown");
  assert.deepEqual(writes[1]?.changes, ["b"]);
  writes[1]?.answer();
  await settle();
  assert.equal(settled, 2);
});
