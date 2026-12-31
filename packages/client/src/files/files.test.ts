// The files shown in a window's sessions (files.ts): the cards found in the store; a copy of another
// machine's hub's file made in pieces and ready by its size and time; a file changed on its hub
// stops its copy, its row says so, an action takes it as it is now; a file gone; two files of one
// name; the copies removed with their session; a hub of this machine taken where it is; the web's
// bytes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FILES_GET_PIECE, type JournalLine } from "#protocol/hub.ts";
import { Logger } from "#protocol/log.ts";
import type { ShownFile } from "#protocol/documents/entries.ts";
import { until } from "#testkit/wait.ts";
import { RequestError } from "../connection.ts";
import type { FileSource } from "../store/planner.ts";
import type { SessionSync, Stored } from "../store/sync.ts";
import { ClientFiles, type CopyStore, type FileDesk, type FileStat } from "./files.ts";
import type { FileReader } from "./fetch.ts";

const ROOT = "/copies";
const MODIFIED = 1_798_600_000_000;

/** The result line of a display_file call that showed `file` as a card. */
function shown(n: number, file: ShownFile): JournalLine {
  return {
    n,
    line: JSON.stringify({ type: "message", id: `r${n}`, parentId: null, message: { role: "toolResult", toolCallId: `c${n}`, toolName: "display_file", content: [], details: { v: 2, kind: "file", path: file.name, file }, isError: false } }),
  };
}

function cardOf(path: string, size: number, modified = MODIFIED): ShownFile {
  return { path, name: path.split("/").at(-1) ?? "", size, modified, type: "application/pdf" };
}

/** A window of one tab (`s1` on `hub`) whose journal holds `lines`; the hub's files; this machine's copies in memory. */
function setup(options: { hub?: string; home?: string; lines: JournalLine[]; hubFiles: Record<string, { bytes: Uint8Array; modified: number }>; desk?: "paths" | "bytes" }) {
  const hub = options.hub ?? "far";
  const stored = new Set<(stored: Stored) => void>();
  const dropped = new Set<(hub: string, sessions: readonly string[]) => void>();
  const sync = {
    store: { shownFiles: (_hub: string, _file: string, from: number, to: number) => options.lines.filter((line) => line.n >= from && line.n < to) },
    onStored: (listener: (stored: Stored) => void) => stored.add(listener),
    onSessionsDropped: (listener: (hub: string, sessions: readonly string[]) => void) => dropped.add(listener),
  } as unknown as SessionSync;
  const requests: { path: string; offset: number }[] = [];
  const reader: FileReader = {
    request: (async (_op: string, args: { path: string; offset: number; length: number }) => {
      requests.push({ path: args.path, offset: args.offset });
      const file = options.hubFiles[args.path];
      if (file === undefined) {
        throw new RequestError({ code: "not_found", message: `${args.path}: no such file` });
      } else {
        const piece = file.bytes.subarray(args.offset, args.offset + Math.min(args.length, FILES_GET_PIECE));
        return { path: args.path, offset: args.offset, size: file.bytes.length, modified: file.modified, base64: Buffer.from(piece).toString("base64") };
      }
    }) as FileReader["request"],
  };
  const disk = new Map<string, { bytes: Uint8Array; modified: number }>();
  const copies: CopyStore = {
    stat: async (path) => {
      const file = disk.get(path) ?? (options.hubFiles[path] !== undefined && options.home === hub ? options.hubFiles[path] : undefined);
      return file !== undefined ? ({ size: file.bytes.length, modified: file.modified } satisfies FileStat) : undefined;
    },
    write: async (path, offset, bytes) => {
      const before = disk.get(path)?.bytes ?? new Uint8Array(0);
      const after = new Uint8Array(offset + bytes.length);
      after.set(before.subarray(0, offset));
      after.set(bytes, offset);
      disk.set(path, { bytes: after, modified: 0 });
    },
    seal: async (part, path, modified) => {
      disk.set(path, { bytes: (disk.get(part) as { bytes: Uint8Array }).bytes, modified });
      disk.delete(part);
    },
    remove: async (path) => {
      for (const key of [...disk.keys()]) {
        if (key === path || key.startsWith(`${path}/`)) {
          disk.delete(key);
        } else {
          // another's
        }
      }
    },
  };
  const effects: string[] = [];
  const saved: { name: string; bytes: Uint8Array }[] = [];
  const desk: FileDesk =
    options.desk === "bytes"
      ? { kind: "bytes", actions: ["open", "save", "hub path"], open: () => undefined, save: (bytes, name) => void saved.push({ name, bytes }) }
      : {
          kind: "paths",
          root: ROOT,
          copies,
          open: async (path) => void effects.push(`open ${path}`),
          reveal: async (path) => void effects.push(`reveal ${path}`),
          copyFile: async (path) => void effects.push(`copyFile ${path}`),
          save: async (path, name) => `~/Downloads/${name} (from ${path})`,
        };
  const copied: string[] = [];
  const files = new ClientFiles({
    desk,
    copyText: (text) => void copied.push(text),
    sync,
    connection: () => reader,
    home: () => options.home ?? "local",
    tabs: () => [{ hub, sessionId: "s1", file: "/s1.jsonl" }],
    log: () => new Logger("tui", () => undefined),
  });
  // a planner of the copies alone: an action's pieces read at once; the background by `background()`
  let source: FileSource | undefined;
  const running = new Set<string>();
  const pump = (): void => {
    for (const job of source?.urgent() ?? []) {
      if (!running.has(job.key)) {
        running.add(job.key);
        void job.step().finally(() => {
          running.delete(job.key);
          pump();
        });
      } else {
        // its piece in flight
      }
    }
  };
  files.plannedBy({ useFiles: (files) => void (source = files), replan: () => queueMicrotask(pump) });
  files.refresh();
  return {
    files,
    disk,
    requests,
    effects,
    copied,
    saved,
    hubFiles: options.hubFiles,
    dropSessions: (sessions: string[]) => [...dropped].forEach((listener) => listener(hub, sessions)),
    /** The background: every copy's pieces, one at a time, until there is nothing to copy. */
    async background(): Promise<number> {
      let pieces = 0;
      for (let job = source?.next(new Set([hub])); job !== undefined; job = source?.next(new Set([hub]))) {
        await job.step();
        pieces += 1;
      }
      return pieces;
    },
    /** Until the cards are found and their copies looked at. */
    found: (count: number) => until(() => files.cardsOf(hub, "s1").length === count && (source?.next(new Set([hub])) !== undefined || count === 0 || hub === (options.home ?? "local")), `${count} cards looked at`),
  };
}

const bytes = (size: number, fill = 1): Uint8Array => new Uint8Array(size).fill(fill);

test("a card of another machine's hub: copied in the background in pieces, ready by its size and time; the actions take the copy", async () => {
  const report = cardOf("/far/home/report.pdf", 2 * FILES_GET_PIECE + 10);
  const world = setup({ lines: [shown(3, report)], hubFiles: { [report.path]: { bytes: bytes(report.size), modified: MODIFIED } } });
  await world.found(1);
  assert.equal(await world.background(), 3, "three pieces");
  const copy = `${ROOT}/far/s1/report.pdf`;
  assert.deepEqual([world.disk.get(copy)?.bytes.length, world.disk.get(copy)?.modified], [report.size, MODIFIED], "whole, with the card's time");
  assert.equal(world.disk.has(`${copy}.part`), false, "the part sealed");
  assert.deepEqual(world.files.actionsOf("far"), ["open", "save", "folder", "copy", "copy path", "hub path"]);

  const asked = world.requests.length;
  assert.equal(await world.files.act("far", "s1", { kind: "file", file: report }, "copy path"), "the path is copied");
  assert.equal(await world.files.act("far", "s1", { kind: "file", file: report }, "open"), undefined);
  assert.equal(await world.files.act("far", "s1", { kind: "file", file: report }, "hub path"), "the hub path is copied");
  assert.deepEqual(world.copied, [copy, report.path]);
  assert.deepEqual(world.effects, [`open ${copy}`]);
  assert.equal(world.requests.length, asked, "a whole copy: nothing read again");
});

test("a part left is resumed from its size; an action on a copy not whole reads its rest at once", async () => {
  const report = cardOf("/far/home/report.pdf", FILES_GET_PIECE + 10);
  const world = setup({ lines: [shown(3, report)], hubFiles: { [report.path]: { bytes: bytes(report.size), modified: MODIFIED } } });
  await world.found(1);
  const path = await world.files.act("far", "s1", { kind: "file", file: report }, "copy path");
  assert.equal(path, "the path is copied");
  assert.deepEqual(world.requests.map((request) => request.offset), [0, FILES_GET_PIECE], "its pieces, from the part's end");
  assert.equal(await world.background(), 0, "nothing left for the background");
});

test("a file changed on its hub since shown: the background stops, the row says so; an action takes it as it is now", async () => {
  const report = cardOf("/far/home/report.pdf", 100);
  const world = setup({ lines: [shown(3, report)], hubFiles: { [report.path]: { bytes: bytes(120, 2), modified: MODIFIED + 1000 } } });
  await world.found(1);
  assert.equal(await world.background(), 1, "one piece: then it stops");
  assert.equal(world.files.driftOf("far", { kind: "file", file: report }), "changed");
  assert.equal(await world.background(), 0, "never again in the background");

  assert.equal(await world.files.act("far", "s1", { kind: "file", file: report }, "save"), `saved to ~/Downloads/report.pdf (from ${ROOT}/far/s1/report.pdf)`);
  assert.deepEqual([world.disk.get(`${ROOT}/far/s1/report.pdf`)?.bytes.length, world.disk.get(`${ROOT}/far/s1/report.pdf`)?.modified], [120, MODIFIED + 1000], "the file as it is now");
  assert.equal(world.files.driftOf("far", { kind: "file", file: report }), "changed", "the row still says it");
});

test("a file gone from its hub: the row says so, an action fails saying so", async () => {
  const report = cardOf("/far/home/report.pdf", 100);
  const world = setup({ lines: [shown(3, report)], hubFiles: {} });
  await world.found(1);
  await world.background();
  assert.equal(world.files.driftOf("far", { kind: "file", file: report }), "gone");
  await assert.rejects(world.files.act("far", "s1", { kind: "file", file: report }, "open"), /report\.pdf is not on the hub/);
});

test("two files of one name in a session: the later one's copy numbered; the copies go with their session", async () => {
  const first = cardOf("/far/a/report.pdf", 10);
  const second = cardOf("/far/b/report.pdf", 20);
  const world = setup({ lines: [shown(3, first), shown(7, second)], hubFiles: { [first.path]: { bytes: bytes(10), modified: MODIFIED }, [second.path]: { bytes: bytes(20), modified: MODIFIED } } });
  await world.found(2);
  // each copy looked at in its own turn: copied as each is
  await until(async () => {
    await world.background();
    return world.disk.size === 2;
  }, "both copied");
  assert.deepEqual([...world.disk.keys()].sort(), [`${ROOT}/far/s1/report (2).pdf`, `${ROOT}/far/s1/report.pdf`]);
  assert.deepEqual(world.files.cardsOf("far", "s1").map((card) => card.file.path), [second.path, first.path], "the last shown first");

  world.dropSessions(["s1"]);
  await until(() => world.disk.size === 0, "the session's copies removed");
  assert.deepEqual(world.files.cardsOf("far", "s1"), [], "its cards forgotten");
});

test("a file of this machine's hub: no copy, the actions take it where it is; one gone says so", async () => {
  const report = cardOf("/home/me/report.pdf", 10);
  const gone = cardOf("/home/me/gone.pdf", 10);
  const world = setup({ hub: "local", home: "local", lines: [shown(3, report), shown(4, gone)], hubFiles: { [report.path]: { bytes: bytes(10), modified: MODIFIED } } });
  await world.found(2);
  assert.deepEqual(world.files.actionsOf("local"), ["open", "save", "folder", "copy", "hub path"], "no copy path");
  assert.equal(await world.background(), 0, "nothing copied");
  assert.equal(await world.files.act("local", "s1", { kind: "file", file: report }, "folder"), undefined);
  assert.deepEqual(world.effects, [`reveal ${report.path}`]);
  await until(() => world.files.driftOf("local", { kind: "file", file: gone }) === "gone", "the gone one told");
  await assert.rejects(world.files.act("local", "s1", { kind: "file", file: gone }, "open"), /gone\.pdf is not on the hub/);
  assert.deepEqual(world.requests, [], "nothing asked of the hub");
});

test("the web: no copies, no background; an action reads the file whole into memory", async () => {
  const report = cardOf("/far/home/report.pdf", FILES_GET_PIECE + 5);
  const world = setup({ desk: "bytes", lines: [shown(3, report)], hubFiles: { [report.path]: { bytes: bytes(report.size, 3), modified: MODIFIED } } });
  await until(() => world.files.cardsOf("far", "s1").length === 1, "the card found");
  assert.equal(await world.background(), 0, "no background");
  assert.deepEqual(world.files.actionsOf("far"), ["open", "save", "hub path"]);
  await world.files.act("far", "s1", { kind: "file", file: report }, "save");
  assert.deepEqual([world.saved[0]?.name, world.saved[0]?.bytes.length, world.saved[0]?.bytes[FILES_GET_PIECE]], ["report.pdf", report.size, 3]);
  assert.equal(world.disk.size, 0);
});
