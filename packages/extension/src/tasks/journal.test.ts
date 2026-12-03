// The journal: every event is recorded in the session and reaches the model once (`wake`, `queue`,
// or the wait that took it); an extension's event is checked — a wrong one is not recorded and its
// reason goes back to the extension; `event_list` selects from an event on, by source, by task.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EVENT_CHANNEL, EVENT_REJECTED_CHANNEL } from "#protocol/tasks.ts";
import { receiveExtensionEvents } from "./extensions.ts";
import { EVENT_ENTRY, Journal } from "./journal.ts";

type Entry = { type: "custom"; customType: string; data: unknown };

/** A session and pi's event bus as far as the journal uses them. */
function setup() {
  const entries: Entry[] = [];
  const sent: { content: string; options: unknown }[] = [];
  const bus = new Map<string, ((data: unknown) => void)[]>();
  const emitted: { channel: string; data: unknown }[] = [];
  const pi = {
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    sendMessage: (message: { content: string }, options: unknown) => sent.push({ content: message.content, options }),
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
  const ctx = { sessionManager: { getBranch: () => entries } } as unknown as ExtensionContext;
  const journal = new Journal();
  journal.attach(pi, ctx);
  const warnings: string[] = [];
  const off = receiveExtensionEvents(pi, journal, (message) => warnings.push(message));
  return { pi, journal, entries, sent, emitted, warnings, off };
}

test("an extension's event is recorded and reaches the model by its notify; the session's numbering goes on", () => {
  const { pi, entries, sent } = setup();
  pi.events.emit(EVENT_CHANNEL, { source: "quake-alerts", text: "M6.1 near Tokyo", facts: { magnitude: 6.1 }, notify: "wake" });
  pi.events.emit(EVENT_CHANNEL, { source: "quake-alerts", text: "M4.0 aftershock", notify: "queue" });
  assert.deepEqual(
    entries.filter((entry) => entry.customType === EVENT_ENTRY).map((entry) => (entry.data as { id: string; source: string }).id),
    ["e1", "e2"],
  );
  assert.deepEqual(sent.map((message) => message.options), [{ triggerTurn: true, deliverAs: "steer" }, { deliverAs: "nextTurn" }]);
  assert.match(sent[0]?.content ?? "", /source: quake-alerts\ntext: M6\.1 near Tokyo\nfacts:\n {2}magnitude: 6\.1/);
});

test("a wrong event is not recorded: its reason goes back to the extension and into the agent's log", () => {
  const { pi, entries, sent, emitted, warnings } = setup();
  for (const [event, reason] of [
    ["an alert", /an object/],
    [{ text: "x", notify: "wake" }, /source/],
    [{ source: "task", text: "x", notify: "wake" }, /source/],
    [{ source: "ci", notify: "wake" }, /text/],
    [{ source: "ci", text: "x" }, /notify: wake .* or queue/],
    [{ source: "ci", text: "x", notify: "none" }, /notify/],
    [{ source: "ci", text: "x", notify: "wake", task: "t1" }, /belongs to no task/],
    [{ source: "ci", text: "x", notify: "wake", facts: { nested: { a: 1 } } }, /facts/],
  ] as const) {
    pi.events.emit(EVENT_CHANNEL, event);
    const rejected = emitted.at(-1);
    assert.equal(rejected?.channel, EVENT_REJECTED_CHANNEL, JSON.stringify(event));
    assert.match((rejected?.data as { reason: string }).reason, reason, JSON.stringify(event));
  }
  assert.deepEqual(entries, []);
  assert.deepEqual(sent, []);
  assert.equal(warnings.length, 8);
});

test("an event the wait took is recorded, not sent", () => {
  const { journal, entries, sent } = setup();
  journal.emit({ source: "task", text: "t1 make: done" }, "awaited");
  assert.equal(entries.length, 1);
  assert.deepEqual(sent, []);
});

test("event_list selects from an event on (its id or a time), by source, by task", () => {
  const { journal } = setup();
  journal.emit({ source: "ci", text: "a" }, "queue");
  const second = journal.emit({ source: "task", text: "b", task: { id: "t1", kind: "command", title: "x", state: "done", startedAt: 0, notify: "wake", facts: { command: "x", cwd: "/", log: "/l", outputBytes: 0, outputLines: 0 } } }, "queue");
  journal.emit({ source: "ci", text: "c" }, "queue");
  assert.deepEqual(journal.list({}).map((event) => event.text), ["a", "b", "c"]);
  assert.deepEqual(journal.list({ since: second.id }).map((event) => event.text), ["b", "c"]);
  assert.deepEqual(journal.list({ since: new Date(second.at).toISOString() }).map((event) => event.text).slice(-2), ["b", "c"]);
  assert.deepEqual(journal.list({ source: "ci" }).map((event) => event.text), ["a", "c"]);
  assert.deepEqual(journal.list({ task: "t1" }).map((event) => event.text), ["b"]);
  assert.throws(() => journal.list({ since: "yesterday" }), /neither an event id .* nor a time/);
});

test("a journal no session is attached to keeps what comes for the next one (a reload); another session drops it", () => {
  const { journal, entries, pi } = setup();
  const ctx = { sessionManager: { getBranch: () => entries } } as unknown as ExtensionContext;
  journal.detach(true);
  journal.emit({ source: "ci", text: "during the reload" }, "queue");
  journal.attach(pi, ctx);
  assert.deepEqual(journal.list({}).map((event) => event.id), ["e1"]);
  journal.detach(false);
  journal.emit({ source: "ci", text: "after the session" }, "queue");
  journal.attach(pi, ctx);
  assert.deepEqual(journal.list({}).map((event) => event.text), ["during the reload"]);
});
