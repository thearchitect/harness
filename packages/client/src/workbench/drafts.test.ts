// A tab's draft against its hub's (drafts.ts), on a fake hub that holds a write until the test lets
// it go: what is typed is never taken back by the hub's older copy while a write is on its way; the
// hub's text comes into a field with nothing of its own, and only then; of two windows typing, the
// one whose write came first wins and the other's text is one undo away, told; a draft in a prompt
// editor takes no typing; a write that cannot go yet (no file, no hub) goes later.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ManualClock } from "#protocol/clock.ts";
import { DRAFT_SAVE_MS, Drafts, type DraftKey, type DraftWrite } from "./drafts.ts";

const TAB: DraftKey = { hub: "h", sessionId: "s" };

/** A hub of one tab: its draft (undefined: the tab is a window's own), its prompt editor, its writes. */
function stand(shared: string | undefined) {
  const hub = { text: shared, editing: false, next: undefined as DraftWrite | undefined };
  const writes: { text: string; base: string; let: () => void }[] = [];
  const told: string[] = [];
  let changes = 0;
  const clock = new ManualClock();
  const drafts = new Drafts({
    hubText: () => hub.text,
    editing: () => hub.editing,
    write: (_key, text, base) =>
      new Promise<DraftWrite>((resolve) => {
        writes.push({
          text,
          base,
          let: () => {
            if (hub.next !== undefined) {
              resolve(hub.next);
            } else if (hub.editing) {
              resolve("locked");
            } else if (hub.text !== undefined && hub.text !== base) {
              resolve("conflict");
            } else {
              hub.text = hub.text !== undefined ? text : undefined;
              resolve("written");
            }
          },
        });
      }),
    displaced: (_key, why) => told.push(why),
    changed: () => (changes += 1),
    clock,
  });
  /** Lets the oldest held write go, and waits for its answer to be taken. */
  const release = async (): Promise<void> => {
    const write = writes.shift();
    assert.ok(write !== undefined, "a write is held");
    write.let();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { hub, writes, told, drafts, clock, release, changes: () => changes };
}

test("typed text stays while its write is on its way: the hub's older copy never takes it back", async () => {
  const { hub, writes, drafts, release } = stand("");
  drafts.typed(TAB, "hello");
  const flushed = drafts.flush();
  assert.deepEqual(writes.map((write) => [write.text, write.base]), [["hello", ""]]);
  drafts.hubChanged(); // the hub's workspace as it was before the write (an event on its way)
  assert.equal(drafts.text(TAB), "hello", "not the hub's old empty draft");
  drafts.typed(TAB, "hello world");
  await release();
  await flushed;
  assert.equal(hub.text, "hello");
  assert.equal(drafts.text(TAB), "hello world", "typed while it was written: kept");
  const rest = drafts.flush();
  assert.deepEqual(writes.map((write) => [write.text, write.base]), [["hello world", "hello"]], "the rest goes over the text the hub has");
  await release();
  await rest;
  assert.equal(hub.text, "hello world");
});

test("the hub's text comes into a field with nothing of its own, as a new version; a field with its own text keeps it", async () => {
  const { hub, drafts, writes, release } = stand("begun on the phone");
  drafts.hold(TAB); // the tab is shown
  assert.deepEqual(drafts.field(TAB), { text: "begun on the phone", version: 0 });
  hub.text = "begun on the phone, and more";
  drafts.hubChanged();
  assert.deepEqual(drafts.field(TAB), { text: "begun on the phone, and more", version: 1 }, "nothing of its own: the hub's");
  drafts.typed(TAB, "mine");
  hub.text = "the phone's again";
  drafts.hubChanged();
  assert.equal(drafts.text(TAB), "mine", "its own text: not replaced");
  const flushed = drafts.flush();
  assert.equal(writes[0]?.base, "begun on the phone, and more", "written over the text it was made from");
  await release();
  await flushed;
  assert.equal(hub.text, "the phone's again", "the phone's came first: not overwritten");
});

test("two windows typing: the write that came first wins; the other's text gives way as a new version, one undo away, told", async () => {
  const { hub, drafts, told, release } = stand("");
  drafts.typed(TAB, "this window's");
  hub.text = "the other window's"; // came first
  const flushed = drafts.flush();
  await release();
  await flushed;
  assert.deepEqual(drafts.field(TAB), { text: "the other window's", version: 1 });
  assert.deepEqual(told, ["conflict"]);
  assert.equal(hub.text, "the other window's");
});

test("the same text from both: no conflict, nothing told", async () => {
  const { hub, drafts, told, writes } = stand("");
  drafts.typed(TAB, "same");
  hub.text = "same";
  drafts.hubChanged();
  await drafts.flush();
  assert.deepEqual([writes.length, told, drafts.field(TAB)], [0, [], { text: "same", version: 0 }]);
});

test("a draft in a prompt editor takes no typing (the field shows its text again); a write refused for it gives way; the editor's text comes as the hub's", async () => {
  const { hub, drafts, told, release } = stand("before the editor");
  drafts.hold(TAB);
  hub.editing = true;
  assert.equal(drafts.locked(TAB), true);
  drafts.typed(TAB, "typed meanwhile");
  assert.deepEqual(drafts.field(TAB), { text: "before the editor", version: 1 }, "not taken: the field shows the draft again");

  hub.editing = false;
  drafts.typed(TAB, "typed as it opened");
  hub.editing = true; // the editor opened on another window as this was typed
  const flushed = drafts.flush();
  await release();
  await flushed;
  assert.deepEqual(told, ["locked"]);
  assert.equal(drafts.text(TAB), "before the editor");

  hub.editing = false;
  hub.text = "written in the editor";
  drafts.hubChanged();
  assert.deepEqual(drafts.field(TAB), { text: "written in the editor", version: 3 });
});

test("a window's own session: its prompt editor's text is its draft; a shared one's comes from its hub", () => {
  const own = stand(undefined);
  own.drafts.editorClosed(TAB, "from the editor");
  assert.deepEqual(own.drafts.field(TAB), { text: "from the editor", version: 1 });
  const shared = stand("the hub's");
  shared.drafts.editorClosed(TAB, "from the editor");
  assert.deepEqual(shared.drafts.field(TAB), { text: "the hub's", version: 0 }, "the hub's workspace brings it");
});

test("the window's own replacement is a new version and goes to the hub within DRAFT_SAVE_MS; typing alone is no new version", async () => {
  const { drafts, writes, clock, hub, release } = stand("");
  drafts.typed(TAB, "typed");
  assert.equal(drafts.field(TAB).version, 0);
  drafts.replace(TAB, "queued\n\ntyped");
  assert.deepEqual(drafts.field(TAB), { text: "queued\n\ntyped", version: 1 });
  assert.equal(writes.length, 0);
  clock.advance(DRAFT_SAVE_MS);
  assert.deepEqual(writes.map((write) => write.text), ["queued\n\ntyped"]);
  await release();
  assert.equal(hub.text, "queued\n\ntyped");
});

test("the hub gone as it was to take a write: the text stays, and goes when it is back, its workspace the same as before", async () => {
  const { hub, drafts, writes, release, clock, told } = stand("");
  hub.next = "offline";
  drafts.typed(TAB, "typed meanwhile");
  const lost = drafts.flush();
  await release();
  await lost;
  assert.equal(drafts.text(TAB), "typed meanwhile");
  hub.next = undefined;
  drafts.hubChanged(); // the hub back, nothing of it changed
  clock.advance(DRAFT_SAVE_MS);
  assert.deepEqual(writes.map((write) => [write.text, write.base]), [["typed meanwhile", ""]]);
  await release();
  assert.equal(hub.text, "typed meanwhile");
  assert.deepEqual(told, [], "nothing gave way");
});

test("a write that cannot go yet (no file, no hub) keeps the text and goes when asked again, never by a timer of its own; a forgotten tab writes nothing", async () => {
  const { hub, drafts, writes, release, clock } = stand("");
  hub.next = "later";
  drafts.typed(TAB, "before its file");
  const first = drafts.flush();
  await release();
  await first;
  assert.equal(drafts.text(TAB), "before its file");
  clock.advance(DRAFT_SAVE_MS);
  assert.equal(writes.length, 0, "not tried again by time: a hub gone would be asked forever");
  hub.next = "failed";
  const second = drafts.flush(TAB);
  await release();
  await second;
  clock.advance(DRAFT_SAVE_MS);
  assert.equal(writes.length, 0, "a failed write neither");
  hub.next = undefined;
  drafts.hubChanged(); // the hub back: its workspace again
  const third = drafts.flush();
  assert.deepEqual(writes.map((write) => write.text), ["before its file"]);
  await release();
  await third;
  assert.equal(hub.text, "before its file");
  drafts.typed(TAB, "then closed");
  drafts.forget(TAB);
  await drafts.flush();
  assert.equal(writes.length, 0);
});
