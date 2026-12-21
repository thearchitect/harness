// The journal: every event is recorded in the session and reaches the model once, in its own mode
// — idle, it starts a run of its mode; a run of its mode takes it; a run of another mode makes it
// wait for that run's end; a wait in a run that grants its mode tells it alone; an event the session
// recorded and never told is told when the session is attached again. An extension's event is
// checked — a wrong one is not recorded and its reason goes back to the extension; `event_list`
// selects from an event on, by source, by task.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { RunMode } from "#protocol/state.ts";
import { EVENT_CHANNEL, EVENT_REJECTED_CHANNEL, type HarnessEvent } from "#protocol/tasks.ts";
import { receiveExtensionEvents } from "./extensions.ts";
import { EVENT_ENTRY, EVENT_MESSAGE_TYPE, Journal, runModeOf } from "./journal.ts";

type Entry = { type: "custom" | "custom_message"; customType: string; data?: unknown; details?: unknown };

/** A session, its run and pi's event bus as far as the journal uses them; a message sent is held in the session as pi holds it. */
function setup() {
  const entries: Entry[] = [];
  const sent: { text: string; mode: RunMode; options: unknown }[] = [];
  const bus = new Map<string, ((data: unknown) => void)[]>();
  const emitted: { channel: string; data: unknown }[] = [];
  let idle = true;
  const pi = {
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    sendMessage: (message: { content: string; customType: string; details: { event: HarnessEvent } }, options: unknown) => {
      sent.push({ text: message.details.event.text, mode: message.details.event.mode, options });
      entries.push({ type: "custom_message", customType: message.customType, details: message.details });
    },
    events: {
      on: (channel: string, handler: (data: unknown) => void) => {
        bus.set(channel, [...(bus.get(channel) ?? []), handler]);
        return () => bus.set(channel, (bus.get(channel) ?? []).filter((candidate) => candidate !== handler));
      },
      emit: (channel: string, data: unknown) => {
        emitted.push({ channel, data });
        for (const handler of bus.get(channel) ?? []) {
          handler(data);
        }
      },
    },
  } as unknown as ExtensionAPI;
  const ctx = { sessionManager: { getBranch: () => entries }, isIdle: () => idle } as unknown as ExtensionContext;
  const journal = new Journal();
  journal.attach(pi, ctx);
  const warnings: string[] = [];
  const off = receiveExtensionEvents(pi, journal, (message) => warnings.push(message));
  /** A run of `mode` starts (its mode decided as it starts); `settled` ends it. */
  const run = (mode: RunMode) => {
    idle = false;
    journal.runStarted(mode);
    return {
      settled: () => {
        idle = true;
        journal.runSettled();
      },
    };
  };
  return { pi, ctx, journal, entries, sent, emitted, warnings, off, run };
}

const START = { triggerTurn: true };
const STEER = { triggerTurn: true, deliverAs: "steer" };

test("idle, an event starts a run of its mode; a run of its mode takes it", () => {
  const { journal, sent, run } = setup();
  journal.emit({ source: "ci", text: "a", mode: "build" });
  assert.deepEqual(sent, [{ text: "a", mode: "build", options: START }]);
  const going = run("build");
  journal.emit({ source: "ci", text: "b", mode: "build" });
  assert.deepEqual(sent.at(-1), { text: "b", mode: "build", options: STEER });
  going.settled();
  assert.equal(sent.length, 2, "nothing waits");
});

test("an event never joins a run of another mode: it waits for its end, then starts its own; the others of its mode join that run", () => {
  const { journal, sent, run } = setup();
  const planning = run("plan");
  journal.emit({ source: "ci", text: "built", mode: "build" });
  journal.emit({ source: "ci", text: "noticed", mode: "plan" });
  journal.emit({ source: "ci", text: "built again", mode: "build" });
  assert.deepEqual(sent, [{ text: "noticed", mode: "plan", options: STEER }], "only the plan event joins the plan run");
  planning.settled();
  assert.deepEqual(sent.at(-1), { text: "built", mode: "build", options: START }, "the first waiting starts its run");
  run("build");
  assert.deepEqual(sent.at(-1), { text: "built again", mode: "build", options: STEER }, "the other of its mode joins it as it starts");
});

test("an event during a run whose mode is not decided yet waits; the run takes it as it starts when it is of its mode", () => {
  const { journal, sent, run } = setup();
  const building = run("build");
  building.settled();
  // the operator's message started a run: busy, its mode decided only as it starts
  const busy = setup();
  (busy.ctx as unknown as { isIdle: () => boolean }).isIdle = () => false;
  busy.journal.emit({ source: "ci", text: "meanwhile", mode: "plan" });
  assert.deepEqual(busy.sent, []);
  busy.journal.runStarted("plan");
  assert.deepEqual(busy.sent, [{ text: "meanwhile", mode: "plan", options: STEER }]);
  assert.deepEqual(sent, []);
});

test("a wait in a run that grants its mode tells it alone; in a lower run its end also starts a run of its mode", () => {
  const { journal, entries, sent, run } = setup();
  const building = run("build");
  journal.emit({ source: "task", text: "t1: done", mode: "build" }, { awaitedIn: "build" });
  journal.emit({ source: "task", text: "t2: done", mode: "plan" }, { awaitedIn: "build" });
  assert.deepEqual(sent, [], "told by the waits");
  assert.deepEqual(
    entries.filter((entry) => entry.type === "custom" && entry.customType === EVENT_ENTRY).map((entry) => (entry.data as { deliver: boolean }).deliver),
    [false, false],
  );
  building.settled();
  const planning = run("plan");
  journal.emit({ source: "task", text: "t3: done", mode: "build" }, { awaitedIn: "plan" });
  assert.deepEqual(sent, [], "a build task's end waits for the plan run's end");
  planning.settled();
  assert.deepEqual(sent, [{ text: "t3: done", mode: "build", options: START }]);
});

test("an event recorded to be told and never told (its agent ended first) is told when the session is attached again; nothing twice", () => {
  const { pi, ctx, journal, entries, sent, run } = setup();
  run("plan");
  journal.emit({ source: "ci", text: "waiting", mode: "build" });
  journal.emit({ source: "task", text: "taken", mode: "plan" }, { awaitedIn: "plan" });
  // the agent ends: a new one attaches the stored session (its queue is gone)
  const fresh = new Journal();
  const idleCtx = { ...ctx, isIdle: () => true } as ExtensionContext;
  fresh.attach(pi, idleCtx);
  assert.deepEqual(sent.map((message) => message.text), ["waiting"], "the untold one, once; not the one a wait took");
  fresh.detach(false);
  fresh.attach(pi, idleCtx);
  assert.deepEqual(sent.map((message) => message.text), ["waiting"], "told already: its message is in the session");
  assert.equal(entries.filter((entry) => entry.type === "custom_message" && entry.customType === EVENT_MESSAGE_TYPE).length, 1);
});

test("a reload keeps the waiting events and tells each once", () => {
  const { pi, ctx, journal, sent, run } = setup();
  const planning = run("plan");
  journal.emit({ source: "ci", text: "built", mode: "build" });
  journal.detach(true);
  journal.attach(pi, ctx);
  assert.equal(sent.length, 0, "still waiting for the plan run");
  planning.settled();
  assert.deepEqual(sent.map((message) => message.text), ["built"]);
});

test("the events of a task waiting for their run take PLAN when the operator asks so", () => {
  const { journal, sent, run } = setup();
  const planning = run("plan");
  const task = { id: "t1", kind: "command", title: "x", state: "done", startedAt: 0, resultMode: "build", facts: { command: "x", cwd: "/", log: "/l", outputBytes: 0, outputLines: 0 } } as const;
  journal.emit({ source: "task", text: "t1: done", mode: "build", task });
  journal.heldOf("t1", "plan");
  planning.settled();
  assert.deepEqual(sent, [{ text: "t1: done", mode: "plan", options: START }]);
});

test("a run's mode: an event's that starts it, with what started it; any other run the operator's", () => {
  const event = (fields: Partial<HarnessEvent>): HarnessEvent => ({ id: "e1", at: 0, source: "ci", text: "x", mode: "build", deliver: true, ...fields });
  const started = (details: HarnessEvent) => ({ messageType: "custom", message: { customType: EVENT_MESSAGE_TYPE, details: { event: details } } });
  assert.deepEqual(runModeOf(started(event({})), "plan"), { mode: "build", cause: { event: "ci" } });
  assert.deepEqual(runModeOf(started(event({ source: "task", mode: "plan", task: { id: "t5" } as HarnessEvent["task"] })), "build"), { mode: "plan", cause: { task: "t5" } });
  assert.deepEqual(runModeOf({ messageType: "user", message: { role: "user" } }, "plan"), { mode: "plan" });
  assert.deepEqual(runModeOf({ messageType: "custom", message: { customType: "other" } }, "build"), { mode: "build" });
});

test("an extension's event is recorded in its mode and told; the session's numbering goes on", () => {
  const { pi, entries, sent } = setup();
  pi.events.emit(EVENT_CHANNEL, { source: "quake-alerts", text: "M6.1 near Tokyo", facts: { magnitude: 6.1 }, mode: "build" });
  pi.events.emit(EVENT_CHANNEL, { source: "quake-alerts", text: "M4.0 aftershock", mode: "plan" });
  assert.deepEqual(
    entries.filter((entry) => entry.type === "custom" && entry.customType === EVENT_ENTRY).map((entry) => (entry.data as { id: string; mode: string }).id + (entry.data as { mode: string }).mode),
    ["e1build", "e2plan"],
  );
  assert.deepEqual(sent[0], { text: "M6.1 near Tokyo", mode: "build", options: START });
});

test("a wrong event is not recorded: its reason goes back to the extension and into the agent's log", () => {
  const { pi, entries, sent, emitted, warnings } = setup();
  for (const [event, reason] of [
    ["an alert", /an object/],
    [{ text: "x", mode: "plan" }, /source/],
    [{ source: "task", text: "x", mode: "plan" }, /source/],
    [{ source: "ci", mode: "plan" }, /text/],
    [{ source: "ci", text: "x" }, /mode: plan or build/],
    [{ source: "ci", text: "x", mode: "simple" }, /mode: plan or build/],
    [{ source: "ci", text: "x", mode: "wake" }, /mode/],
    [{ source: "ci", text: "x", mode: "plan", task: "t1" }, /belongs to no task/],
    [{ source: "ci", text: "x", mode: "plan", facts: { nested: { a: 1 } } }, /facts/],
  ] as const) {
    pi.events.emit(EVENT_CHANNEL, event);
    const rejected = emitted.at(-1);
    assert.equal(rejected?.channel, EVENT_REJECTED_CHANNEL, JSON.stringify(event));
    assert.match((rejected?.data as { reason: string }).reason, reason, JSON.stringify(event));
  }
  assert.deepEqual(entries, []);
  assert.deepEqual(sent, []);
  assert.equal(warnings.length, 9);
});

test("event_list selects from an event on (its id or a time), by source, by task", () => {
  const { journal } = setup();
  journal.emit({ source: "ci", text: "a", mode: "plan" });
  const second = journal.emit({ source: "task", text: "b", mode: "plan", task: { id: "t1", kind: "command", title: "x", state: "done", startedAt: 0, resultMode: "plan", facts: { command: "x", cwd: "/", log: "/l", outputBytes: 0, outputLines: 0 } } });
  journal.emit({ source: "ci", text: "c", mode: "plan" });
  assert.deepEqual(journal.list({}).map((event) => event.text), ["a", "b", "c"]);
  assert.deepEqual(journal.list({ since: second.id }).map((event) => event.text), ["b", "c"]);
  assert.deepEqual(journal.list({ since: new Date(second.at).toISOString() }).map((event) => event.text).slice(-2), ["b", "c"]);
  assert.deepEqual(journal.list({ source: "ci" }).map((event) => event.text), ["a", "c"]);
  assert.deepEqual(journal.list({ task: "t1" }).map((event) => event.text), ["b"]);
  assert.throws(() => journal.list({ since: "yesterday" }), /neither an event id .* nor a time/);
});

test("a journal no session is attached to keeps what comes for the next one (a reload); another session drops it", () => {
  const { journal, entries, pi, ctx } = setup();
  journal.detach(true);
  journal.emit({ source: "ci", text: "during the reload", mode: "plan" });
  journal.attach(pi, ctx);
  assert.deepEqual(journal.list({}).map((event) => event.id), ["e1"]);
  journal.detach(false);
  journal.emit({ source: "ci", text: "after the session", mode: "plan" });
  journal.attach(pi, { ...ctx, sessionManager: { getBranch: () => entries } } as ExtensionContext);
  assert.deepEqual(journal.list({}).map((event) => event.text), ["during the reload"]);
});
