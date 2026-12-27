// A client's copy of a hub's workspace with its own changes over it: shown at once, written one
// write at a time, never sent when they change nothing shown (a tab seen again); the hub's answer
// and other clients' events confirm it by revision, an older one never taking back a newer; a
// refused change is gone from what is shown. The hub is played by hand with the same rules
// (applyTabChanges), so nothing waits for time.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceData, WorkspaceTab } from "#protocol/hub.ts";
import { applyTabChanges, tabsOfEntries, type TabChange } from "#protocol/workspace-changes.ts";
import { RequestError } from "../connection.ts";
import { WorkspaceSync } from "./workspace-sync.ts";

const tab = (id: string, rest: Partial<WorkspaceTab> = {}): WorkspaceTab => ({ kind: "session", sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p", ...rest });
const ref = (id: string) => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p" });
const ids = (sync: WorkspaceSync): string[] => tabsOfEntries(sync.views.get("h")?.entries ?? []).map((each) => each.sessionId);
const settle = () => new Promise<void>((done) => setImmediate(done));

/** A hub by hand: it applies each write when the test answers it, by the same rules. */
function fakeHub(initial: WorkspaceTab[]) {
  let state: WorkspaceData = { revision: 1, entries: initial, editing: [] };
  const writes: { changes: TabChange[]; answer: () => void; refuse: (error: unknown) => void }[] = [];
  return {
    get state() {
      return state;
    },
    writes,
    /** Another client's change, applied on the hub (its event comes as the test says). */
    apply(changes: TabChange[]): WorkspaceData {
      state = { ...state, revision: state.revision + 1, entries: [...applyTabChanges(state.entries, changes)] };
      return state;
    },
    send(_hub: string, changes: TabChange[]): Promise<WorkspaceData> {
      return new Promise<WorkspaceData>((answer, refuse) => {
        writes.push({ changes, answer: () => answer(this.apply(changes)), refuse });
      });
    },
  };
}

function made(hub: ReturnType<typeof fakeHub>) {
  const refused: string[] = [];
  let changes = 0;
  const sync = new WorkspaceSync({
    send: (name, sent) => hub.send(name, sent),
    refused: (_hub, error) => refused.push(error.message),
    changed: () => (changes += 1),
  });
  sync.confirm("h", hub.state);
  return { sync, refused, changes: () => changes };
}

test("a change shows at once and is written once; the hub's answer shows the same", async () => {
  const hub = fakeHub([tab("a"), tab("b")]);
  const { sync } = made(hub);
  sync.change("h", { kind: "open", tab: ref("c"), after: "a" });
  assert.deepEqual(ids(sync), ["a", "c", "b"], "shown before the hub answers");
  assert.equal(hub.writes.length, 1);
  hub.writes[0]?.answer();
  await settle();
  assert.deepEqual(ids(sync), ["a", "c", "b"]);
  assert.equal(sync.views.get("h")?.revision, 2);
  assert.equal(sync.pending("h"), 0);
});

test("a change of nothing shown is not sent: a tab seen again, however often", async () => {
  const hub = fakeHub([tab("a", { seen: 5 })]);
  const { sync } = made(hub);
  for (let redraw = 0; redraw < 50; redraw += 1) {
    sync.change("h", { kind: "seen", sessionId: "a", seen: 5 });
  }
  assert.equal(hub.writes.length, 0, "seen as far already");
  for (let redraw = 0; redraw < 50; redraw += 1) {
    sync.change("h", { kind: "seen", sessionId: "a", seen: 9 });
  }
  assert.deepEqual(
    hub.writes.map((write) => write.changes),
    [[{ kind: "seen", sessionId: "a", seen: 9 }]],
    "one write: the view has the mark from the first on",
  );
  hub.writes[0]?.answer();
  await settle();
  assert.equal(hub.writes.length, 1);
});

test("another client's change in the middle of a write: both shown, nothing to retry", async () => {
  const hub = fakeHub([tab("a"), tab("b")]);
  const { sync } = made(hub);
  sync.change("h", { kind: "move", sessionId: "b", after: null });
  sync.confirm("h", hub.apply([{ kind: "close", sessionId: "a" }])); // its event comes first
  assert.deepEqual(ids(sync), ["b"]);
  hub.writes[0]?.answer();
  await settle();
  assert.deepEqual(ids(sync), ["b"]);
  assert.deepEqual(tabsOfEntries(hub.state.entries).map((each) => each.sessionId), ["b"], "the hub has the same");
});

test("an older revision never takes back a newer one", () => {
  const hub = fakeHub([tab("a")]);
  const { sync } = made(hub);
  const older = hub.state;
  sync.confirm("h", hub.apply([{ kind: "open", tab: ref("b") }]));
  sync.confirm("h", older);
  assert.deepEqual(ids(sync), ["a", "b"]);
});

test("a refused change is gone from what is shown, and said", async () => {
  const hub = fakeHub([tab("a")]);
  const { sync, refused } = made(hub);
  sync.change("h", { kind: "close", sessionId: "a" });
  assert.deepEqual(ids(sync), []);
  hub.writes[0]?.refuse(new RequestError({ code: "forbidden", message: "no" }));
  await settle();
  assert.deepEqual(ids(sync), ["a"]);
  assert.deepEqual(refused, ["no"]);
});

test("a write the connection lost is shown still and goes again when it is back", async () => {
  const hub = fakeHub([tab("a")]);
  const { sync } = made(hub);
  sync.change("h", { kind: "open", tab: ref("b") });
  hub.writes[0]?.refuse(new Error("closed"));
  await settle();
  assert.deepEqual(ids(sync), ["a", "b"]);
  sync.resume("h");
  assert.equal(hub.writes.length, 2);
  hub.writes[1]?.answer();
  await settle();
  assert.deepEqual(tabsOfEntries(hub.state.entries).map((each) => each.sessionId), ["a", "b"]);
});
