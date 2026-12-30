// The store stays a copy of its hubs' journals whatever the delivery (D3): journals grown as trees,
// rewritten under a new generation, their journal_appended lost, duplicated, carried inline or as a
// hint alone, delivered in any order, reconnections reconciling with the list; answers ending early
// at the hub's limit. After each reconciliation every copy is its file, entry by entry; what is
// derived along each branch is what the agent model draws of it; and an answer written in a window
// shows once — as the message in flight until the journal holds it, then as its item alone (D6).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { JournalLine, SessionListItem } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import { memoryStore } from "#testkit/store.ts";
import { RequestError } from "../connection.ts";
import { AgentModel } from "../model/agent-model.ts";
import { TranscriptSource } from "../model/transcript-source.ts";
import { itemsOfEntry, scanItem, type Entry } from "../model/entry-items.ts";
import type { NoticeScan } from "../model/notices.ts";
import { parseEntry } from "./ingest.ts";
import { SessionSync, type JournalHint, type JournalRead } from "./sync.ts";
import { ReadPlanner } from "./planner.ts";

/** A small seeded generator (mulberry32): the same run for the same seed. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Journal = { generation: string; lines: string[] };

const HUB = "h";

const usage = (missed: boolean) =>
  missed
    ? { input: 30_000, output: 1, cacheRead: 0, cacheWrite: 1, totalTokens: 30_002, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
    : { input: 1, output: 1, cacheRead: 30_000, cacheWrite: 1, totalTokens: 30_003, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`delivery in any order, lost or twice, rewrites and reconnections: every copy is its file (seed ${seed})`, async () => {
    const next = random(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    const files = new Map<string, Journal>();
    let generations = 0;
    let stamp = 1_000;
    const store = memoryStore();
    // what the sync and the planner warned of: a failure names them
    const warnings: string[] = [];
    const logger = new Logger("tui", (record) => (record.level === "warn" ? warnings.push(JSON.stringify(record)) : undefined));
    const sync = new SessionSync({
      store,
      log: () => logger,
      read: async (_hub, file, generation, from, to): Promise<JournalRead> => {
        const journal = files.get(file);
        if (journal === undefined) {
          throw new RequestError({ code: "not_found", message: `no ${file}` });
        } else if (generation !== "" && generation !== journal.generation) {
          throw new RequestError({ code: "generation_changed", message: "another", generation: journal.generation });
        } else {
          // the hub's limit: an answer may end early
          const limit = 1 + Math.floor(next() * 12);
          const count = journal.lines.length;
          const end = Math.min(to, count + 1);
          const last = Math.min(end, from + limit);
          const entries = journal.lines.slice(from - 1, last - 1).map((line, at) => ({ n: from + at, line }));
          return { generation: journal.generation, count, entries, ...(last < end ? { next: last } : {}) };
        }
      },
    });
    const list = (): SessionListItem[] => [...files].map(([path, journal]) => ({ id: path, path, cwd: "/", modified: 0, messageCount: 0, generation: journal.generation, count: journal.lines.length }) as unknown as SessionListItem);

    // one session drawn in a window, as its agent's (the last entry its leaf)
    const shown = "/s/shown.jsonl";
    const model = new AgentModel("a");
    const source = new TranscriptSource(model, sync, { hub: HUB, leaf: () => undefined });
    source.want({ from: 0, to: 0, following: true });
    // read as a window loading everything ahead reads: the shown one's need, then every listed journal whole
    const planner = new ReadPlanner({
      sync,
      attention: () => ({ tabs: [], shown: undefined, needs: [source.need() ?? []].flat(), recent: [], prefetch: "all" }),
      lists: () => [...files.keys()].map((file) => ({ hub: HUB, file })),
      hubs: () => [HUB],
      readList: async () => undefined,
      log: () => logger,
      now: () => 0,
    });
    model.onChange(() => planner.replan());
    const settled = async (): Promise<void> => {
      planner.replan();
      await planner.settled();
      await source.settled();
      if (planner.busy) {
        await settled();
      } else {
        // read and drawn
      }
    };
    let inFlight: { timestamp: number } | undefined;

    const write = (file: string, count: number): JournalLine[] => {
      const journal = files.get(file) ?? { generation: `g${(generations += 1)}`, lines: [] };
      files.set(file, journal);
      const ids = journal.lines.flatMap((line) => parseEntry(line)?.id ?? []);
      const added: JournalLine[] = [];
      for (let k = 0; k < count; k += 1) {
        const id = `${journal.generation}-${journal.lines.length}`;
        // mostly the last entry's child; now and then another branch
        const parentId = ids.length === 0 ? null : next() < 0.85 ? (ids.at(-1) ?? null) : pick(ids);
        stamp += 1;
        const kind = next();
        const entry =
          kind < 0.4
            ? { type: "message", id, parentId, message: { role: "user", content: `question ${id} ${pick(["alpha", "Beta", "gamma"])}`, timestamp: stamp } }
            : kind < 0.9
              ? { type: "message", id, parentId, message: { role: "assistant", content: [{ type: "text", text: `answer ${id}` }], api: "openai-completions", provider: "scenario", model: "scripted", usage: usage(next() < 0.3), stopReason: "stop", timestamp: stamp } }
              : kind < 0.95
                ? { type: "compaction", id, parentId, summary: `summary ${id}`, tokensBefore: 10 }
                : { type: "custom", id, parentId, customType: "harness-prefix-change", data: { v: 1 } };
        journal.lines.push(JSON.stringify(entry));
        ids.push(id);
        added.push({ n: journal.lines.length, line: JSON.stringify(entry) });
      }
      return added;
    };

    const pending: JournalHint[] = [];
    const tell = (file: string, added: JournalLine[]): void => {
      const journal = files.get(file);
      assert.ok(journal !== undefined);
      const hint: JournalHint = { file, generation: journal.generation, count: journal.lines.length, ...(next() < 0.5 ? { entries: added } : {}) };
      const fate = next();
      if (fate < 0.2) {
        // lost
      } else if (fate < 0.35) {
        pending.push(hint, hint); // twice
      } else {
        pending.push(hint);
      }
    };

    await source.track({ file: shown, generation: "", count: 0 });
    for (let round = 0; round < 6; round += 1) {
      for (let step = 0; step < 12; step += 1) {
        const action = next();
        const file = pick([shown, "/s/b.jsonl", "/s/c.jsonl"]);
        if (action < 0.75) {
          const added = write(file, 1 + Math.floor(next() * 4));
          const last = parseEntry(added.at(-1)?.line ?? null);
          const message = last?.message as { role?: string; timestamp?: number } | undefined;
          if (file === shown && message?.role === "assistant" && message.timestamp !== undefined) {
            // the answer was written in this window: in flight until its journal holds it
            inFlight = { timestamp: message.timestamp };
            model.apply({ type: "message_end", message: { ...message } } as never);
          } else {
            // another session's, or no answer
          }
          tell(file, added);
        } else if (action < 0.85 && files.has(file)) {
          // the file rewritten: another journal in it
          files.set(file, { generation: `g${(generations += 1)}`, lines: [] });
          tell(file, write(file, 1 + Math.floor(next() * 3)));
        } else if (pending.length > 0) {
          // what was told, in any order
          const at = Math.floor(next() * pending.length);
          const [hint] = pending.splice(at, 1);
          await sync.told(HUB, hint as JournalHint);
        } else {
          // nothing to deliver
        }
      }
      // a reconnection: the list reconciles, what each copy lacks is read
      pending.length = 0;
      await sync.reconcile(HUB, list(), Date.now());
      await settled();

      for (const [file, journal] of files) {
        const count = journal.lines.length;
        assert.deepEqual(await store.journal(HUB, file), { generation: journal.generation, count, whole: true }, `${file} as its hub has it; warned: ${warnings.join("\n")}`);
        const stored = await store.lines(HUB, file, Int32Array.from({ length: count }, (_, at) => at + 1));
        assert.deepEqual(
          stored.map((line) => line.line),
          journal.lines,
          `${file}: its entries`,
        );
        // what is derived along its branch: the branch's items, each followed by the notices it brings measured along it
        const branch = await store.branch(HUB, file, undefined);
        assert.ok(branch?.complete === true);
        const entries = stored.filter((line) => branch.numbers.includes(line.n)).map((line) => JSON.parse(line.line) as Entry);
        let scan: NoticeScan = {};
        const expected = entries.flatMap((entry) =>
          itemsOfEntry(entry).flatMap((item) => {
            const measured = scanItem(scan, item);
            scan = measured.scan;
            return [item.key, ...measured.notices.map((notice, index) => `${item.key}#notice${index} ${notice.text}`)];
          }),
        );
        const rows = (await store.window(HUB, file, branch.numbers, 0, 1_000_000)).map(({ item }) => (item.kind === "notice" ? `${item.key} ${item.text}` : item.key));
        assert.deepEqual(rows, expected, `${file}: derived along its branch`);
      }

      // the answer written in the window: shown once
      const written = inFlight;
      await settled();
      const inBranch = written !== undefined ? model.items.filter((item) => item.kind === "message" && item.message.timestamp === written.timestamp).length : 0;
      if (written !== undefined && inBranch > 0) {
        assert.equal(inBranch, 1, "its item once");
        assert.notEqual(model.streaming?.timestamp, written.timestamp, "no longer in flight once the transcript holds it");
        assert.equal((await store.answers(HUB, shown, [written.timestamp])).length > 0, true);
      } else {
        // no answer written in the window, or on a branch not drawn (the file rewritten, a later entry elsewhere)
      }
    }
    source.stop();
  });
}
