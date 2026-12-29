// The session's journal: the events the model is told — a task's end, a command's watched line, an
// extension's message. Each event is recorded in the session (`harness-event`) as it comes and
// reaches the model exactly once, in its own mode (protocol/tasks.ts): when the agent is idle it
// starts a run of that mode; during a run of its mode it joins it; during a run of another mode it
// waits, and the run's end starts its own. A wait that took the event in a run whose mode grants it
// tells it alone (`deliver: false`). The operator sees each delivered event in the transcript.
//
// Events wait in order; a run of any mode takes, as it starts, every waiting event of its mode.
// Delivery is read from the session: an event recorded to be delivered whose message the session
// does not hold (its agent ended first) is delivered when the session is attached again.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { systemClock, type Clock } from "#protocol/clock.ts";
import type { RunCause } from "#protocol/modes.ts";
import type { RunMode } from "#protocol/state.ts";
import { eventForModel, grants, type HarnessEvent } from "#protocol/tasks.ts";
import { toYaml } from "../core/yaml.ts";
import { customData, ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

export const EVENT_ENTRY = ENTRY_TYPES.event.type;
export const EVENT_MESSAGE_TYPE = "harness-event";

/** What selects events of the journal: from an event on (its id or time), of a source, of a task. */
export type EventFilter = { since?: string; source?: string; task?: string };

/**
 * How an event is emitted: a wait in a run of `awaitedIn` takes it (that run tells it when it grants
 * its mode); `tellNobody`: recorded, never delivered (the end of a task the agent that gave the work
 * stopped: nobody waits for it).
 */
export type EmitOptions = { awaitedIn?: RunMode; tellNobody?: boolean };

export class Journal {
  private readonly clock: Clock;
  private pi: ExtensionAPI | undefined;
  private ctx: ExtensionContext | undefined;
  private counter = 0;
  /** Events that came while no extension instance was attached (a reload in progress), not written yet. */
  private pending: { event: Omit<HarnessEvent, "id"> }[] = [];
  /** Events written and waiting for a run of their mode, in the order they came; a reload keeps them. */
  private held: HarnessEvent[] = [];
  /** The mode of the run going on, from its start (before_agent_start) to its settle; undefined between runs. */
  private runMode: RunMode | undefined;
  /** Whether what comes while none is attached is kept: during a reload, not after the session ended. */
  private keeping = true;
  /** An event was sent to start a run that has not started yet. */
  private starting = false;
  /** Told of every event written and of each change of what waits (settled, state.ts). */
  private readonly listeners = new Set<(event: HarnessEvent | undefined) => void>();

  constructor(clock: Clock = systemClock) {
    this.clock = clock;
  }

  /**
   * The session the events go to, through this extension instance: what came meanwhile is written
   * and delivered, and so is every event the session recorded to be delivered and never got.
   */
  attach(pi: ExtensionAPI, ctx: ExtensionContext): void {
    this.pi = pi;
    this.ctx = ctx;
    this.keeping = true;
    this.counter = 0;
    const recorded = this.list({});
    for (const event of recorded) {
      this.counter = Math.max(this.counter, Number(event.id.slice(1)) || 0);
    }
    const told = toldEvents(ctx);
    const waiting = new Set(this.held.map((event) => event.id));
    for (const event of recorded) {
      if (event.deliver && !told.has(event.id) && !waiting.has(event.id)) {
        this.deliver(event);
      } else {
        // told, taken by a wait, or waiting already
      }
    }
    const pending = this.pending;
    this.pending = [];
    for (const { event } of pending) {
      this.write({ ...event, id: this.nextId() });
    }
    if (ctx.isIdle()) {
      // what waited through a reload starts its run now
      this.startNext();
    } else {
      // the run going on settles and starts the next
    }
  }

  /** The extension instance ends: a reload keeps what comes meanwhile and what waits for the next one; another session drops it. */
  detach(reload: boolean): void {
    this.pi = undefined;
    this.ctx = undefined;
    this.keeping = reload;
    this.starting = false;
    if (reload) {
      // kept for the next instance
    } else {
      this.pending = [];
      this.held = [];
    }
    this.changed(undefined);
  }

  /** Told of every event written, and of each change of what waits for a run. */
  onChange(listener: (event: HarnessEvent | undefined) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(event: HarnessEvent | undefined): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /** Whether an event waits for a run, or a run one started has not begun yet. */
  busy(): boolean {
    return this.starting || this.held.length > 0 || this.pending.length > 0;
  }

  /** A run of `mode` starts (its mode decided): the events waiting for its mode join it, in order. */
  runStarted(mode: RunMode): void {
    this.runMode = mode;
    this.starting = false;
    const joining = this.held.filter((event) => event.mode === mode);
    this.held = this.held.filter((event) => event.mode !== mode);
    for (const event of joining) {
      this.send(event, "steer");
    }
    this.changed(undefined);
  }

  /** The run settled: the first event waiting starts a run of its own mode (the others of its mode join it as it starts). */
  runSettled(): void {
    this.runMode = undefined;
    this.startNext();
    this.changed(undefined);
  }

  private startNext(): void {
    const [first, ...rest] = this.held;
    if (first !== undefined) {
      this.held = rest;
      this.send(first, "start");
    } else {
      // nothing waits
    }
  }

  /** The events of a task waiting for their run take PLAN (the operator asked not to act on its result). */
  heldOf(taskId: string, mode: RunMode): void {
    this.held = this.held.map((event) => (event.task?.id === taskId ? { ...event, mode } : event));
  }

  private nextId(): string {
    this.counter += 1;
    return `e${this.counter}`;
  }

  /** An event: recorded and delivered in its mode (or kept until an instance attaches). */
  emit(event: Omit<HarnessEvent, "id" | "at" | "deliver">, options: EmitOptions = {}): HarnessEvent {
    const at = this.clock.now();
    const deliver = options.tellNobody !== true && (options.awaitedIn === undefined || !grants(options.awaitedIn, event.mode));
    if (this.pi === undefined) {
      // numbered when it is written
      const kept: HarnessEvent = { ...event, id: "", at, deliver };
      if (this.keeping) {
        this.pending.push({ event: kept });
      } else {
        // the session it belonged to ended: another does not take it
      }
      return kept;
    } else {
      const written: HarnessEvent = { ...event, id: this.nextId(), at, deliver };
      this.write(written);
      return written;
    }
  }

  private write(event: HarnessEvent): void {
    const pi = this.pi;
    if (pi === undefined) {
      throw new Error("the journal has no session to write to");
    } else {
      pi.appendEntry<HarnessEvent>(EVENT_ENTRY, writeEntry(ENTRY_TYPES.event, event));
      if (event.deliver) {
        this.deliver(event);
      } else {
        // the wait that took it tells it, in a run that grants its mode; or nobody is to be told
      }
      this.changed(event);
    }
  }

  /** Delivery by the table: idle, it starts its run; a run of its mode takes it; another run's end lets it start its own. */
  private deliver(event: HarnessEvent): void {
    const idle = this.ctx?.isIdle() ?? false;
    if (idle && this.held.length === 0) {
      this.send(event, "start");
    } else if (!idle && this.runMode === event.mode) {
      this.send(event, "steer");
    } else {
      // a run of another mode, a run whose mode is not decided yet, or events before it: it waits its turn
      this.held.push(event);
    }
  }

  private send(event: HarnessEvent, how: "start" | "steer"): void {
    const pi = this.pi;
    if (pi === undefined) {
      this.held.unshift(event); // detached meanwhile: the next instance delivers it
    } else {
      const message = { customType: EVENT_MESSAGE_TYPE, content: toYaml(eventForModel(event, this.clock.now())), display: true, details: { event } };
      switch (how) {
        case "start":
          // the run it starts begins later: the work goes on meanwhile
          this.starting = true;
          pi.sendMessage(message, { triggerTurn: true });
          break;
        case "steer":
          pi.sendMessage(message, { triggerTurn: true, deliverAs: "steer" });
          break;
        default:
          throw new Error(`unknown delivery: ${String(how satisfies never)}`);
      }
    }
  }

  /** One event of the journal by its id. */
  get(id: string): HarnessEvent | undefined {
    return this.list({}).find((event) => event.id === id);
  }

  /** The journal's events in order, as selected. */
  list(filter: EventFilter): HarnessEvent[] {
    const all = (this.ctx?.sessionManager.getBranch() ?? [])
      .map((entry) => customData<HarnessEvent>(ENTRY_TYPES.event, entry))
      .filter((event): event is HarnessEvent => event !== undefined);
    return filteredEvents(all, filter);
  }
}

/** A journal's events, in order, as selected: this session's, or another's read from its journal. */
export function filteredEvents(all: HarnessEvent[], filter: EventFilter): HarnessEvent[] {
  const from = filter.since !== undefined ? sinceIndex(all, filter.since) : 0;
  return all.slice(from).filter((event) => (filter.source === undefined || event.source === filter.source) && (filter.task === undefined || event.task?.id === filter.task));
}

/**
 * The mode of a run and what started it, from the message that starts it: an event of the journal
 * starts a run in its own mode; any other run takes `requested` (the operator's message's mode).
 */
export function runModeOf(start: { messageType?: unknown; message?: unknown }, requested: RunMode): { mode: RunMode; cause?: RunCause } {
  const message = start.message as { customType?: unknown; details?: { event?: HarnessEvent } } | undefined;
  const event = start.messageType === "custom" && message?.customType === EVENT_MESSAGE_TYPE ? message.details?.event : undefined;
  if (event !== undefined) {
    return { mode: event.mode, cause: event.task !== undefined ? { task: event.task.id } : { event: event.source } };
  } else {
    return { mode: requested };
  }
}

/** The events whose message the session holds: told to the model already. */
function toldEvents(ctx: ExtensionContext): Set<string> {
  const told = new Set<string>();
  for (const entry of ctx.sessionManager.getBranch()) {
    const message = entry as { type: string; customType?: string; details?: { event?: { id?: unknown } } };
    if (message.type === "custom_message" && message.customType === EVENT_MESSAGE_TYPE && typeof message.details?.event?.id === "string") {
      told.add(message.details.event.id);
    } else {
      // not an event's message
    }
  }
  return told;
}

/** Where `since` starts: at the event of that id, or at the first event at or after that time. */
function sinceIndex(events: HarnessEvent[], since: string): number {
  const byId = events.findIndex((event) => event.id === since);
  if (byId >= 0) {
    return byId;
  } else {
    const time = Date.parse(since);
    if (Number.isNaN(time)) {
      throw new Error(`since: neither an event id (e12) nor a time (ISO 8601): ${since}`);
    } else {
      const index = events.findIndex((event) => event.at >= time);
      return index >= 0 ? index : events.length;
    }
  }
}
