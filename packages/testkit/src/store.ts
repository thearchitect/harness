// A client's store for the tests: the TUI's (node:sqlite) in memory, nothing kept; and a model's
// transcript drawn from a journal through it, as a client draws it.

import type { AgentModel } from "#client/model/agent-model.ts";
import { TranscriptSource } from "#client/model/transcript-source.ts";
import { SqlStore } from "#client/store/store.ts";
import { SessionSync } from "#client/store/sync.ts";
import { Logger } from "#protocol/log.ts";
import { nodeSqlDriver } from "#tui/sql-node.ts";

export function memoryStore(): SqlStore {
  return new SqlStore(nodeSqlDriver(":memory:"));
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
  const source = new TranscriptSource(model, sync, { hub: "h", leaf: () => undefined });
  source.want({ from: 0, to: 0, following: true });
  await source.track({ file: "/f", generation: "g", count: lines.length });
  await source.load();
  return source;
}
