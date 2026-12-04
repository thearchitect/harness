// The session's journal: the events the model is told — a task's end, a command's watched line, an
// extension's message. Each event is recorded in the session (`harness-event`) as it comes and
// reaches the model exactly once: by its notification (`wake`: it steers the run going on or
// starts one; `queue`: it comes with the model's next run), or, when the model waits for the task,
// in the answer of that wait alone. The operator sees each notification in the transcript.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { systemClock, type Clock } from "#protocol/clock.ts";
import { eventForModel, type HarnessEvent, type NotifyPolicy } from "#protocol/tasks.ts";
import { toYaml } from "../core/yaml.ts";
import { customData, ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";

export const EVENT_ENTRY = ENTRY_TYPES.event.type;
export const EVENT_MESSAGE_TYPE = "harness-event";

/** How an event reaches the model: by its notification, or in the answer of the wait that took it. */
export type Delivery = NotifyPolicy | "awaited";

/** What selects events of the journal: from an event on (its id or time), of a source, of a task. */
export type EventFilter = { since?: string; source?: string; task?: string };

type Pending = { event: HarnessEvent; delivery: Delivery };

export class Journal {
  private readonly clock: Clock;
  private pi: ExtensionAPI | undefined;
  private ctx: ExtensionContext | undefined;
  private counter = 0;
  /** Events that came while no extension instance was attached (a reload in progress). */
  private pending: Pending[] = [];
  /** Whether what comes while none is attached is kept: during a reload, not after the session ended. */
  private keeping = true;

  constructor(clock: Clock = systemClock) {
    this.clock = clock;
  }

  /** The session the events go to, through this extension instance; what came meanwhile goes now. */
  attach(pi: ExtensionAPI, ctx: ExtensionContext): void {
    this.pi = pi;
    this.ctx = ctx;
    this.keeping = true;
    this.counter = 0;
    for (const event of this.list({})) {
      this.counter = Math.max(this.counter, Number(event.id.slice(1)) || 0);
    }
    const pending = this.pending;
    this.pending = [];
    for (const { event, delivery } of pending) {
      this.write({ ...event, id: this.nextId() }, delivery);
    }
  }

  /** The extension instance ends: a reload keeps what comes meanwhile for the next one; another session drops it. */
  detach(reload: boolean): void {
    this.pi = undefined;
    this.ctx = undefined;
    this.keeping = reload;
    if (reload) {
      // kept for the next instance
    } else {
      this.pending = [];
    }
  }

  private nextId(): string {
    this.counter += 1;
    return `e${this.counter}`;
  }

  /** An event: recorded and delivered (or kept until an instance attaches). */
  emit(event: Omit<HarnessEvent, "id" | "at">, delivery: Delivery): HarnessEvent {
    const at = this.clock.now();
    if (this.pi === undefined) {
      // numbered when it is written
      const kept: HarnessEvent = { ...event, id: "", at };
      if (this.keeping) {
        this.pending.push({ event: kept, delivery });
      } else {
        // the session it belonged to ended: another does not take it
      }
      return kept;
    } else {
      const written: HarnessEvent = { ...event, id: this.nextId(), at };
      this.write(written, delivery);
      return written;
    }
  }

  private write(event: HarnessEvent, delivery: Delivery): void {
    const pi = this.pi;
    if (pi === undefined) {
      throw new Error("the journal has no session to write to");
    } else {
      pi.appendEntry<HarnessEvent>(EVENT_ENTRY, writeEntry(ENTRY_TYPES.event, event));
      const message = { customType: EVENT_MESSAGE_TYPE, content: toYaml(eventForModel(event, this.clock.now())), display: true, details: { event } };
      switch (delivery) {
        case "wake":
          pi.sendMessage(message, { triggerTurn: true, deliverAs: "steer" });
          break;
        case "queue":
          pi.sendMessage(message, { deliverAs: "nextTurn" });
          break;
        case "awaited":
          break; // the wait that took it tells it
        default:
          throw new Error(`unknown delivery: ${String(delivery satisfies never)}`);
      }
    }
  }

  /** The journal's events in order, as selected. */
  list(filter: EventFilter): HarnessEvent[] {
    const all = (this.ctx?.sessionManager.getBranch() ?? [])
      .map((entry) => customData<HarnessEvent>(ENTRY_TYPES.event, entry))
      .filter((event): event is HarnessEvent => event !== undefined);
    const from = filter.since !== undefined ? sinceIndex(all, filter.since) : 0;
    return all.slice(from).filter((event) => (filter.source === undefined || event.source === filter.source) && (filter.task === undefined || event.task?.id === filter.task));
  }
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
