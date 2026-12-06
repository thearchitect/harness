// Events of other extensions: they send them on pi's event bus (`harness:event`) — an alert, a CI
// run's end, a mail — and the journal records and delivers them as it does a task's, in the mode the
// extension gives each (plan, build or simple), whatever mode the session is in: extensions are the
// operator's own code. An extension creates no tasks: `task` is not an event's field of theirs. A
// rejected event is not recorded; its reason goes back on `harness:event-rejected` and into the
// agent's log.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isRunMode } from "#protocol/modes.ts";
import type { RunMode } from "#protocol/state.ts";
import { EVENT_CHANNEL, EVENT_REJECTED_CHANNEL } from "#protocol/tasks.ts";
import type { Journal } from "./journal.ts";

/** What an extension sends: who it is, the text the model and the operator read, its data, the mode it is handled in. */
export type ExtensionEvent = { source: string; text: string; facts?: Record<string, string | number | boolean>; mode: RunMode };

/** The event an extension sent, or why it is not one. */
export function checkExtensionEvent(data: unknown): { ok: true; event: ExtensionEvent } | { ok: false; reason: string } {
  const record = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  const facts = record?.facts;
  if (record === undefined) {
    return { ok: false, reason: "an event is an object: { source, text, mode, facts? }" };
  } else if (typeof record.source !== "string" || record.source.trim() === "" || record.source === "task") {
    return { ok: false, reason: "source: the extension's name, a non-empty string other than \"task\"" };
  } else if (typeof record.text !== "string" || record.text.trim() === "") {
    return { ok: false, reason: "text: what the model and the operator read, a non-empty string" };
  } else if (!isRunMode(record.mode)) {
    return { ok: false, reason: "mode: plan, build or simple — the mode the event is handled in" };
  } else if ("task" in record) {
    return { ok: false, reason: "task: an extension's event belongs to no task (tasks are the model's: task_start)" };
  } else if (facts !== undefined && !isFacts(facts)) {
    return { ok: false, reason: "facts: an object of strings, numbers and booleans" };
  } else {
    return { ok: true, event: { source: record.source.trim(), text: record.text, mode: record.mode, ...(facts !== undefined ? { facts } : {}) } };
  }
}

function isFacts(value: unknown): value is Record<string, string | number | boolean> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((fact) => typeof fact === "string" || typeof fact === "number" || typeof fact === "boolean");
}

/** Takes the extensions' events into the journal for as long as this extension instance lives. */
export function receiveExtensionEvents(pi: ExtensionAPI, journal: Journal, warn: (message: string) => void): () => void {
  return pi.events.on(EVENT_CHANNEL, (data) => {
    const checked = checkExtensionEvent(data);
    if (checked.ok) {
      journal.emit(checked.event);
    } else {
      warn(`an extension's event is rejected: ${checked.reason}`);
      pi.events.emit(EVENT_REJECTED_CHANNEL, { event: data, reason: checked.reason });
    }
  });
}
