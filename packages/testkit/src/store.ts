// A client's store for the tests: the TUI's (node:sqlite) in memory, nothing kept; sources shown to
// a read planner as a window shows them; and a model's transcript drawn from a journal through it,
// as a client draws it.

import type { AgentModel } from "#client/model/agent-model.ts";
import { TranscriptSource } from "#client/model/transcript-source.ts";
import { ReadPlanner } from "#client/store/planner.ts";
import { SqlStore } from "#client/store/store.ts";
import { SessionSync } from "#client/store/sync.ts";
import { Logger } from "#protocol/log.ts";
import { nodeSqlDriver } from "#tui/sql-node.ts";

export function memoryStore(): SqlStore {
  return new SqlStore(nodeSqlDriver(":memory:"));
}

/**
 * Sources shown as a window without tabs shows them (ClientModel without views): each one's need
 * read by a planner of its own over `sync` (P0 alone), its whole journal while `whole` is set (as an
 * open search wants it), its lanes; a lane that cannot be read told to it.
 */
export class ShownSources {
  readonly planner: ReadPlanner;
  /** Whether every journal shown is read whole. */
  whole = false;
  private readonly sources: TranscriptSource[] = [];

  constructor(sync: SessionSync, hubs: readonly string[] = ["h"]) {
    this.planner = new ReadPlanner({
      sync,
      attention: () => ({
        tabs: [],
        shown: undefined,
        needs: this.sources.flatMap((source) => {
          const need = source.need();
          return need !== undefined ? [{ ...need, whole: need.whole || this.whole }] : [];
        }),
        recent: [],
        prefetch: "off",
      }),
      lists: () => [],
      hubs: () => hubs,
      readList: async () => undefined,
      log: () => new Logger("tui", () => undefined),
      now: Date.now,
    });
    this.planner.onFailed((hub, file) => {
      for (const source of this.sources) {
        if (source.hub === hub) {
          source.failedToRead(file);
        } else {
          // another hub's
        }
      }
    });
    this.planner.onWhole((hub, file) => {
      for (const source of this.sources) {
        if (source.hub === hub) {
          source.madeWhole(file);
        } else {
          // another hub's
        }
      }
    });
  }

  /** A source shown from now on: what it needs is read as its model changes. */
  show(source: TranscriptSource): TranscriptSource {
    this.sources.push(source);
    source.model.onChange(() => this.planner.replan());
    this.planner.replan();
    return source;
  }

  /** Every journal shown read whole from now on. */
  readWhole(): Promise<void> {
    this.whole = true;
    this.planner.replan();
    return this.settled();
  }

  /** Resolves once nothing is read or drawn any more: what each window needs is in its model. */
  async settled(): Promise<void> {
    this.planner.replan();
    await this.planner.settled();
    await Promise.all(this.sources.map((source) => source.settled()));
    if (this.planner.busy || this.sources.some((source) => source.loading)) {
      await this.settled();
    } else {
      // read and drawn
    }
  }
}

/**
 * A journal of these entries (each without a parent the child of the one before it) drawn into the
 * model as a client draws it: copied into a store, its window held from the start to the end.
 */
export async function drawJournal(model: AgentModel, entries: readonly unknown[]): Promise<TranscriptSource> {
  const linked = (entries as { id?: string; parentId?: string | null }[]).map((entry, at) => ("parentId" in entry ? entry : { ...entry, parentId: at === 0 ? null : (entries[at - 1] as { id?: string }).id }));
  const lines = linked.map((entry, at) => ({ n: at + 1, line: JSON.stringify(entry) }));
  const sync = new SessionSync({
    store: memoryStore(),
    log: () => new Logger("tui", () => undefined),
    read: async (_hub, _file, _generation, from, to) => ({ generation: "g", count: lines.length, entries: lines.slice(from - 1, to - 1) }),
  });
  const shown = new ShownSources(sync);
  const source = shown.show(new TranscriptSource(model, sync, { hub: "h", leaf: () => undefined }));
  source.want({ from: 0, to: 0, following: true });
  await source.track({ file: "/f", generation: "g", count: lines.length });
  await shown.readWhole();
  return source;
}
