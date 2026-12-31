// A client following an agent keeps it as the agent has it, whatever turn its answers and records
// come in: the snapshot an attach answers with, and the records the hub sends right after it in the
// same chunk, make one state — the records are not lost under the snapshot.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HapRecord, SnapshotData } from "#protocol/hap.ts";
import type { HubFrame, Transport } from "#protocol/hub.ts";
import { initialHarnessState } from "#protocol/state.ts";
import { PROTOCOL_VERSION } from "#protocol/version.ts";
import { ManualClock } from "#protocol/clock.ts";
import { HubConnection, RequestError } from "../connection.ts";
import { ClientModel, RECONNECT_MS } from "./client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { until } from "#testkit/wait.ts";
import type { SessionListItem, WorkspaceTab } from "#protocol/hub.ts";
import { PAGES } from "../store/planner.ts";
import { tabsOf } from "../workbench/screen.ts";
import { Workbench } from "../workbench/workbench.ts";

type Sent = { k: string; id?: string; op?: string; args?: unknown; agent?: string; rec?: { type: string; id?: string } };

/** A hub the test plays: it answers the client's start-up requests itself and hands every other frame to the test. */
function fakeHub() {
  let deliver: ((frame: HubFrame) => void) | undefined;
  const others: Sent[] = [];
  const waiting = new Set<() => void>();
  const transport: Transport = {
    send: (frame) => {
      const sent = frame as Sent;
      if (sent.k === "hello") {
        queueMicrotask(() => deliver?.({ k: "welcome", protocol: PROTOCOL_VERSION, harness: "test", hub: "h", host: {} as never, pid: 1, user: "u", hostname: "host", machine: "u@host" }));
      } else if (sent.k === "req" && (sent.op === "workspace_get" || sent.op === "hub_status" || sent.op === "agents_list")) {
        const data = sent.op === "workspace_get" ? { revision: 0, entries: [], editing: [] } : sent.op === "hub_status" ? { network: { enabled: false }, devices: [] } : { agents: [] };
        queueMicrotask(() => deliver?.({ k: "res", id: sent.id ?? "", ok: true, data }));
      } else {
        others.push(sent);
        for (const wake of waiting) {
          wake();
        }
      }
    },
    onFrame: (listener) => {
      deliver = listener as (frame: HubFrame) => void;
      return () => undefined;
    },
    onClose: () => () => undefined,
    close: () => undefined,
  };
  /** The next frame the client sends that matches. */
  const sent = (match: (frame: Sent) => boolean): Promise<Sent> =>
    new Promise((resolve) => {
      const look = (): void => {
        const found = others.find(match);
        if (found !== undefined) {
          others.splice(others.indexOf(found), 1);
          waiting.delete(look);
          resolve(found);
        } else {
          // not yet
        }
      };
      waiting.add(look);
      look();
    });
  /** How many frames the client sent that match and nothing took yet. */
  const pending = (match: (frame: Sent) => boolean): number => others.filter(match).length;
  /** Frames delivered to the client in one turn, as one chunk of the hub's stream. */
  const chunk = (...frames: HubFrame[]): void => {
    for (const frame of frames) {
      deliver?.(frame);
    }
  };
  return { transport, sent, chunk, pending };
}

/**
 * A hub whose answers the test decides, a new connection of it at each `open`: `respond` gives an
 * answer's data, a RequestError, or a function that sends the answer itself (its frames in one chunk).
 */
function listingHub(respond: (op: string, args: unknown, tell: (...frames: HubFrame[]) => void, close: () => void) => unknown) {
  let opened = 0;
  let closed = 0;
  const open = async (): Promise<HubConnection> => {
    opened += 1;
    let deliver: ((frame: HubFrame) => void) | undefined;
    let ended: ((reason: string) => void) | undefined;
    let over = false;
    const close = (): void => {
      if (!over) {
        over = true;
        closed += 1;
        ended?.("gone");
      } else {
        // closed already
      }
    };
    const tell = (...frames: HubFrame[]): void => frames.forEach((frame) => deliver?.(frame));
    const transport: Transport = {
      send: (frame) => {
        const sent = frame as Sent;
        if (sent.k === "hello") {
          queueMicrotask(() => tell({ k: "welcome", protocol: PROTOCOL_VERSION, harness: "test", hub: "h", host: {} as never, pid: 1, user: "u", hostname: "host", machine: "u@host" }));
        } else {
          queueMicrotask(() => {
            const answer = respond(sent.op ?? "", sent.args, tell, close);
            if (over) {
              // closed instead of an answer
            } else if (answer instanceof RequestError) {
              tell({ k: "res", id: sent.id ?? "", ok: false, error: { code: answer.code, message: answer.message } as never });
            } else if (typeof answer === "function") {
              (answer as (id: string) => void)(sent.id ?? "");
            } else {
              tell({ k: "res", id: sent.id ?? "", ok: true, data: answer });
            }
          });
        }
      },
      onFrame: (listener) => (deliver = listener),
      onClose: (listener) => (ended = listener),
      close,
    };
    return HubConnection.open(transport, { client: "test" });
  };
  return { open, opened: () => opened, closed: () => closed };
}

const startUp = (op: string): unknown => (op === "workspace_get" ? { revision: 1, entries: [], editing: [] } : op === "hub_status" ? { network: { enabled: false }, devices: [], pairings: [], seq: 1 } : {});
const listed = (id: string) => ({ id, sessionId: `s-${id}`, cwd: "/p", startedAt: 0, summary: { status: "idle", mode: "plan", waiting: 0, tasks: { running: 0 }, lastActivity: 0, seq: 1 } });

describe("a connection being set up while its hub's agents come and go", () => {
  test("an agent whose exit came right after the list of them does not come back with the list", async () => {
    const hub = listingHub((op, _args, tell) => {
      if (op === "agents_list") {
        // the answer and the exit in one chunk: the exit is handled before the answer's continuation
        return (id: string) => tell({ k: "res", id, ok: true, data: { agents: [listed("a1"), listed("a2")] } }, { k: "evt", event: { ev: "agent_exited", agent: "a1", code: 0, seq: 1 } as never });
      } else {
        return startUp(op);
      }
    });
    const client = new ClientModel(memoryStore());
    await client.addEndpoint(hub.open, { home: true, name: "h", clock: new ManualClock() }).first;
    assert.deepEqual([...client.agents.keys()], ["h/a2"], "no ghost of the one that exited");
    client.dispose();
  });

  test("an agent gone before it is attached leaves the connection up, with the others", async () => {
    const hub = listingHub((op, args) =>
      op === "agents_list" ? { agents: [listed("a1"), listed("a2")] } : op === "agent_attach" && (args as { agent: string }).agent === "a1" ? new RequestError({ code: "not_found", message: "no agent a1" }) : startUp(op),
    );
    const client = new ClientModel(memoryStore());
    await client.addEndpoint(hub.open, { home: true, name: "h", clock: new ManualClock() }).first;
    assert.equal(client.hubs.get("h")?.state, "online");
    assert.deepEqual([hub.opened(), hub.closed()], [1, 0]);
    client.dispose();
  });

  test("a connection that fails as it is set up is closed, and one next attempt follows", async () => {
    let broken = true;
    const hub = listingHub((op, _args, _tell, close) => {
      if (op === "agents_list" && broken) {
        broken = false;
        close();
        return undefined;
      } else {
        return op === "agents_list" ? { agents: [] } : startUp(op);
      }
    });
    const clock = new ManualClock();
    const client = new ClientModel(memoryStore());
    await assert.rejects(client.addEndpoint(hub.open, { home: true, name: "h", clock }).first, /closed/);
    assert.equal(client.hubs.get("h")?.state, "offline");
    clock.advance(RECONNECT_MS[0] ?? 0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(client.hubs.get("h")?.state, "online");
    clock.advance(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(hub.opened(), 2, "the failure made one attempt, not one for the loss and one for the failure");
    client.dispose();
  });
});

const runningSession = { sessionId: "s", cwd: "/p", leaf: null, thinkingLevel: "off", activity: "running" as const, queue: { steering: [] }, usage: { costUsd: 0 } };

/** The agent's state as of its record 10: a run on, nothing written yet. */
function snapshot(): SnapshotData {
  return {
    journal: { file: "", generation: "", count: 0 },
    unwritten: [],
    session: runningSession,
    state: initialHarnessState(),
    interactions: [],
    status: {},
    seq: 10,
    messages: 0,
  };
}

const before: HapRecord = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "in the snapshot already" }] }, seq: 10 } as HapRecord;
const answer: HapRecord = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "background report" }] }, seq: 11 } as HapRecord;
const idle: HapRecord = { type: "harness_session", session: { ...runningSession, activity: "idle" }, seq: 12 } as HapRecord;

const summary = { status: "running" as const, mode: "plan" as const, title: "t", waiting: 0, tasks: { running: 0, failed: 0 }, lastActivity: 0, costUsd: 0, seq: 0 };

async function connected() {
  const hub = fakeHub();
  const client = new ClientModel(memoryStore());
  await client.addConnection(await HubConnection.open(hub.transport, { client: "test" }), { home: true, name: "h" });
  client.noteAgent("h", { id: "a1", sessionId: "s", cwd: "/p", startedAt: 0, summary });
  return { hub, client };
}

/** Once the model, at a change of its own, meets the condition (at once when it does already). */
function changedUntil(model: { onChange(listener: () => void): () => void }, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const off = model.onChange(() => {
      if (condition()) {
        off();
        resolve();
      } else {
        // not yet
      }
    });
    if (condition()) {
      off();
      resolve();
    } else {
      // its next changes tell
    }
  });
}

type Shown = { items: readonly { kind: string; message?: unknown }[]; streaming: unknown };

/** The messages the model shows: the transcript's and the one written in flight. */
function shown(model: Shown): unknown[] {
  return [...model.items.filter((item) => item.kind === "message").map((item) => item.message), ...(model.streaming !== undefined ? [model.streaming] : [])];
}

function count(model: Shown, text: string): number {
  return shown(model).filter((message) => JSON.stringify(message).includes(text)).length;
}

function says(model: Shown, text: string): boolean {
  return count(model, text) > 0;
}

describe("following an agent", () => {
  test("the records that come in the same turn as the snapshot's answer are not lost under it", async () => {
    const { hub, client } = await connected();
    const following = client.follow("h", "a1");
    const attach = await hub.sent((frame) => frame.k === "req" && frame.op === "agent_attach");
    // the hub read the agent's answer to its snapshot and the records after it in one chunk
    hub.chunk({ k: "res", id: attach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: snapshot() } }, { k: "hap", agent: "a1", rec: answer }, { k: "hap", agent: "a1", rec: idle });
    const model = await following;

    assert.ok(says(model, "background report"), "the answer after the snapshot is shown");
    assert.equal(model.running, false, "the run's end after the snapshot holds");
  });

  test("the records the hub sends before the snapshot's answer: those it includes are not drawn twice, those after it are drawn once", async () => {
    const { hub, client } = await connected();
    const following = client.follow("h", "a1");
    const attach = await hub.sent((frame) => frame.k === "req" && frame.op === "agent_attach");
    hub.chunk({ k: "hap", agent: "a1", rec: before }, { k: "hap", agent: "a1", rec: answer });
    hub.chunk({ k: "res", id: attach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: snapshot() } }, { k: "hap", agent: "a1", rec: idle });
    const model = await following;
    assert.equal(count(model, "in the snapshot already"), 0, "the snapshot has it: not drawn as a live record");
    assert.equal(count(model, "background report"), 1);
    assert.equal(model.running, false);
  });

  test("after a record lost the snapshot asked for again and the records in its turn make one state", async () => {
    const { hub, client } = await connected();
    const following = client.follow("h", "a1");
    const attach = await hub.sent((frame) => frame.k === "req" && frame.op === "agent_attach");
    hub.chunk({ k: "res", id: attach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: snapshot() } });
    const model = await following;
    // record 11 never came
    hub.chunk({ k: "hap", agent: "a1", rec: { type: "queue_update", seq: 12 } as HapRecord });
    const asked = await hub.sent((frame) => frame.k === "hap" && frame.rec?.type === "harness_snapshot");
    hub.chunk(
      { k: "hap", agent: "a1", rec: { type: "harness_response", id: asked.rec?.id ?? "", ok: true, data: { ...snapshot(), seq: 12 } } as HapRecord },
      { k: "hap", agent: "a1", rec: { ...answer, seq: 13 } as HapRecord },
      { k: "hap", agent: "a1", rec: { ...idle, seq: 14 } as HapRecord },
    );
    await changedUntil(model, () => count(model, "background report") > 0);
    assert.equal(count(model, "background report"), 1, "the answer after the snapshot asked again");
    assert.equal(model.running, false);
  });

  test("an agents event while it is being followed in full does not lower it to summaries", async () => {
    const { hub, client } = await connected();
    const following = client.follow("h", "a1");
    const attach = await hub.sent((frame) => frame.k === "req" && frame.op === "agent_attach");
    hub.chunk({ k: "evt", event: { ev: "agents", agents: [{ id: "a1", sessionId: "s", cwd: "/p", startedAt: 0, summary }] } });
    hub.chunk({ k: "res", id: attach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: snapshot() } });
    await following;
    assert.equal(hub.pending((frame) => frame.k === "req" && frame.op === "agent_attach"), 0, "no summary attach after the full one");
  });

  test("an unfollow whose source's last drawing makes the window follow the agent again: the summary attach goes first, the new follow keeps its own source", async () => {
    const { hub, client } = await connected();
    const attach = (frame: Sent): boolean => frame.k === "req" && frame.op === "agent_attach";
    // a written journal: the source draws from the store (synchronous here) as it lets its window go
    const written: SnapshotData = { ...snapshot(), journal: { file: "/p/s.jsonl", generation: "g", count: 1 } };
    const following = client.follow("h", "a1");
    const first = await hub.sent(attach);
    hub.chunk({ k: "res", id: first.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: written } });
    await following;

    // the window's reaction (wantedAgents): the agent of the tab shown followed again whenever it is not
    let again: Promise<unknown> | undefined;
    client.onChange(() => {
      if (!client.followed("h", "a1")) {
        again = client.follow("h", "a1");
      } else {
        // followed: nothing to do
      }
    });
    const unfollowing = client.unfollow("h", "a1");
    assert.equal(hub.pending(attach), 2, "the summary attach and the new follow's, both sent as the unfollow began");
    const summaryAttach = await hub.sent(attach);
    const fullAttach = await hub.sent(attach);
    assert.deepEqual([summaryAttach, fullAttach].map((frame) => (frame.args as { level: string }).level), ["summary", "full"], "the follow after the unfollow: the hub ends with the full stream");
    hub.chunk({ k: "res", id: summaryAttach.id ?? "", ok: true, data: { agent: { id: "a1" } } });
    await unfollowing;
    hub.chunk({ k: "res", id: fullAttach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: written } });
    await again;

    const model = client.full.get("h/a1");
    assert.ok(model !== undefined, "followed again");
    assert.ok(client.sourceOf(model) !== undefined, "the new follow's source kept: its window is drawn from the store");
  });

  test("a followed agent's tab takes its mode from the model; one not followed from its summary", async () => {
    const { hub, client } = await connected();
    const own = [{ hub: "h", sessionId: "s", cwd: "/p" }];
    assert.equal(tabsOf(client, own)[0]?.mode, "plan", "not followed: the summary's");
    const following = client.follow("h", "a1");
    const attach = await hub.sent((frame) => frame.k === "req" && frame.op === "agent_attach");
    hub.chunk({ k: "res", id: attach.id ?? "", ok: true, data: { agent: { id: "a1" }, snapshot: { ...snapshot(), state: { ...initialHarnessState(), mode: "build" } } } });
    await following;
    assert.equal(client.summary("h", "a1")?.mode, "plan", "the summary not yet told of the BUILD run");
    assert.equal(tabsOf(client, own)[0]?.mode, "build", "followed: the model's, as the agent row of the same window");
  });

  test("a summary made from an earlier record does not replace a newer one", async () => {
    const { hub, client } = await connected();
    hub.chunk({ k: "evt", event: { ev: "summary", agent: "a1", summary: { ...summary, title: "newer", seq: 20 } } });
    hub.chunk({ k: "evt", event: { ev: "summary", agent: "a1", summary: { ...summary, title: "older", seq: 5 } } });
    assert.equal(client.summary("h", "a1")?.title, "newer");
  });
});

test("a prompt editor that exited stays as it is until opened again: shown between its exit and its hub's editor_closed, it starts no editor", async () => {
  const { hub, client } = await connected();
  const editor = client.promptEditor("h", "s", "/p", () => "draft", true);
  const opening = editor.open(80, 24);
  const open = await hub.sent((frame) => frame.k === "req" && frame.op === "editor_open");
  hub.chunk({ k: "res", id: open.id ?? "", ok: true, data: { screen: "", seq: 0 } });
  await opening;
  hub.chunk({ k: "evt", event: { ev: "terminal_exit", session: "prompt:s", code: 0, seq: 1 } });
  assert.equal(editor.state, "exited");

  // the window draws it again before the hub's editor_closed
  const shown = client.promptEditor("h", "s", "/p", () => "draft");
  // a view opens what it shows only when closed (terminal-view.ts): an exited one stays as it is
  assert.equal(shown, editor, "the editor that exited, not a new, closed one a view would open");
  assert.equal(shown.state, "exited");

  assert.notEqual(client.promptEditor("h", "s", "/p", () => "draft", true), editor, "opened again by the operator: a new one");
});

describe("a window's start", () => {
  test("the session it opens is read first: nothing is read ahead while the window shows nothing", async () => {
    const COUNT = 2000;
    const session = (name: string): SessionListItem => ({ id: `s-${name}`, path: `/s/${name}.jsonl`, cwd: "/p", created: 0, modified: 0, mtime: 0, generation: `g-${name}`, count: COUNT, messageCount: COUNT });
    const tabs = ["a", "b", "c"].map(session);
    const background = session("bg");
    const entries: WorkspaceTab[] = tabs.map((tab) => ({ kind: "session", sessionId: tab.id, sessionFile: tab.path, cwd: tab.cwd }));
    // every journal_read the hub was sent; each refused (not as gone: the tab stays, the file is left)
    const reads: { file: string; from: number; to: number; limit: { entries: number } }[] = [];
    const hub = listingHub((op, args) => {
      if (op === "workspace_get") {
        return { revision: 1, entries, editing: [] };
      } else if (op === "agents_list") {
        return { agents: [] };
      } else if (op === "sessions_list") {
        return { sessions: [...tabs, background] };
      } else if (op === "journal_read") {
        reads.push(args as (typeof reads)[number]);
        return new RequestError({ code: "internal", message: "refused by the test" });
      } else if (op === "agent_start") {
        return new RequestError({ code: "agent_failed", message: "no agents here" });
      } else {
        return startUp(op);
      }
    });
    const client = new ClientModel(memoryStore());
    await client.addEndpoint(hub.open, { home: true, name: "h", clock: new ManualClock() }).first;
    const workbench = new Workbench(client, { cwd: "/p", clock: new ManualClock() });
    client.changed();

    // the tabs and the list known, the store asked what it holds: nothing read while nothing is shown
    await until(() => client.listed.size === tabs.length + 1 && !client.planner.busy, "the list read, the planner settled");
    assert.equal(reads.length, 0, `nothing read ahead before the window shows something: ${JSON.stringify(reads)}`);

    // the start opens its session (`--session`): its end, P0's page, is the first read
    const opened = tabs[1] as SessionListItem;
    await workbench.openSession("h", { id: opened.id, path: opened.path, cwd: opened.cwd }, "background");
    await until(() => reads.length > 0, "the window's first read");
    const first = reads[0];
    assert.equal(first?.file, opened.path, `the first read is the opened session's: ${JSON.stringify(reads)}`);
    assert.equal(first?.limit.entries, PAGES[0].entries, "P0's page");
    assert.equal(first?.to, COUNT + 1, "to its end");
    workbench.stop();
    client.dispose();
  });
});
