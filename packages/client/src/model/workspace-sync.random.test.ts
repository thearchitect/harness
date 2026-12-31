// The entries (tabs and separators) of a hub's clients under anything that may happen between them, in any order: changes made
// here and in another window, answers and events held on their way, connections lost with a write
// applied or not, a hub started again from an older copy of its workspace. Whatever came, once
// everything on its way arrived the window shows what the hub has, and nothing waits. Each run is made
// from a seed: a failure names it, and the same seed plays the same run.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceData, WorkspaceEntry } from "#protocol/hub.ts";
import { applyTabChanges, type TabChange } from "#protocol/workspace-changes.ts";
import { WorkspaceSync } from "./workspace-sync.ts";

const RUNS = 300;
const STEPS = 60;
const IDS = ["a", "b", "c", "d", "e"];
const SEPARATORS = ["x1", "x2"];

const ref = (id: string) => ({ sessionId: id, sessionFile: `/s/${id}.jsonl`, cwd: "/p" });
const settle = () => new Promise<void>((done) => setImmediate(done));

/** Numbers from a seed (mulberry32). */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

/** A hub and its one wire to the client: what it sends arrives in order, when the test lets it. */
class FakeHub {
  state: WorkspaceData = { revision: 1, entries: IDS.slice(0, 3).map((id): WorkspaceEntry => ({ kind: "session", ...ref(id) })), editing: [] };
  private saved: WorkspaceData = this.state;
  online = false;
  /** On the way to the hub, and from it. */
  private inbound: (() => void)[] = [];
  private outbound: (() => void)[] = [];
  private waiting = new Set<(error: Error) => void>();
  readonly sync: WorkspaceSync;

  constructor() {
    this.sync = new WorkspaceSync({
      send: (_hub, changes) => this.send(changes),
      refused: (_hub, error) => assert.fail(`refused: ${error.message}`),
      changed: () => undefined,
    });
    this.connect();
  }

  private send(changes: TabChange[]): Promise<WorkspaceData> {
    if (!this.online) {
      throw new Error("offline");
    } else {
      return new Promise((resolve, reject) => {
        this.waiting.add(reject);
        this.inbound.push(() => {
          this.apply(changes);
          const answer = this.state;
          this.outbound.push(() => {
            this.waiting.delete(reject);
            resolve(answer);
          });
        });
      });
    }
  }

  /** Changes applied on the hub, whoever made them: told to the client by an event. */
  apply(changes: TabChange[]): void {
    const entries = applyTabChanges(this.state.entries, changes);
    if (entries !== this.state.entries) {
      this.state = { ...this.state, revision: this.state.revision + 1, entries: [...entries] };
      const told = this.state;
      this.outbound.push(() => this.sync.confirm("h", told));
    } else {
      // nothing changed: nothing told
    }
  }

  keep(): void {
    this.saved = this.state;
  }

  /** The hub handles the next request; the client gets the next frame. */
  handle(): void {
    this.inbound.shift()?.();
  }

  deliver(): void {
    this.outbound.shift()?.();
  }

  idle(): boolean {
    return this.inbound.length === 0 && this.outbound.length === 0;
  }

  /** The wire breaks: what was on it is lost, whatever the hub did of it. */
  lose(): void {
    this.online = false;
    this.inbound = [];
    this.outbound = [];
    for (const reject of this.waiting) {
      reject(new Error("closed"));
    }
    this.waiting.clear();
  }

  /** The hub gone and started again from its last good copy: a smaller revision may come back. */
  restart(): void {
    this.lose();
    this.state = this.saved;
  }

  /** A new connection, as ClientModel sets it up: the workspace asked for, then what waited goes. */
  connect(): void {
    this.online = true;
    this.sync.begin("h");
    this.inbound.push(() => {
      const answer = this.state;
      this.outbound.push(() => {
        this.sync.confirm("h", answer);
        this.sync.resume("h");
      });
    });
  }
}

function changeOf(below: (count: number) => number): TabChange {
  const id = IDS[below(IDS.length)] ?? "a";
  const anchors = [...IDS, ...SEPARATORS];
  const other = anchors[below(anchors.length)] ?? "b";
  switch (below(6)) {
    case 0:
      return { kind: "open", tab: ref(id), ...(below(2) === 0 ? { after: other } : {}) };
    case 1:
      return { kind: "close", sessionId: id };
    case 2:
      return { kind: "move", sessionId: id, after: below(3) === 0 || id === other ? null : other };
    case 3:
      return { kind: "separate", id: SEPARATORS[below(SEPARATORS.length)] ?? "x1", before: id };
    case 4:
      return { kind: "name", id: SEPARATORS[below(SEPARATORS.length)] ?? "x1", ...(below(3) === 0 ? {} : { name: below(2) === 0 ? "later" : " soon " }) };
    default:
      return { kind: "seen", sessionId: id, seen: 1 + below(50) };
  }
}

test("whatever is lost, late or restored, the window ends showing what its hub has", async () => {
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const below = random(seed);
    const hub = new FakeHub();
    const steps: string[] = [];
    // the first workspace: a window changes nothing before it
    hub.handle();
    hub.deliver();
    await settle();

    for (let step = 0; step < STEPS; step += 1) {
      const chosen = below(12);
      if (chosen < 4) {
        const change = changeOf(below);
        steps.push(`here ${JSON.stringify(change)}`);
        hub.sync.change("h", change);
      } else if (chosen < 6) {
        const change = changeOf(below);
        steps.push(`elsewhere ${JSON.stringify(change)}`);
        hub.apply([change]);
      } else if (chosen < 8) {
        steps.push("handle");
        hub.handle();
      } else if (chosen < 10) {
        steps.push("deliver");
        hub.deliver();
      } else if (chosen === 10) {
        steps.push("keep");
        hub.keep();
      } else if (!hub.online) {
        steps.push("connect");
        hub.connect();
      } else {
        const restarted = below(2) === 0;
        steps.push(restarted ? "restart" : "lose");
        if (restarted) {
          hub.restart();
        } else {
          hub.lose();
        }
      }
      await settle();
    }

    // everything on its way arrives, the hub back if it was gone
    if (!hub.online) {
      hub.connect();
    } else {
      // connected
    }
    for (let left = 1000; !hub.idle(); left -= 1) {
      assert.ok(left > 0, `seed ${seed}: the writes never end\n${steps.join("\n")}`);
      hub.handle();
      hub.deliver();
      await settle();
    }
    assert.equal(hub.sync.pending("h"), 0, `seed ${seed}: something waits forever\n${steps.join("\n")}`);
    assert.deepEqual(hub.sync.views.get("h")?.entries, hub.state.entries, `seed ${seed}: the window shows another state than its hub's\n${steps.join("\n")}`);
  }
});
