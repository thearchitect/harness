// A window's start on a large home, on the product (HARNESS_BUNDLE's bin/harness, skipped without
// it): many sessions no tab shows, whose reading in the background takes far longer than the shown
// tab's end, and four tabs. Proven by the order of the window's and its hub's log records and by
// the frames the window draws, never by time:
// - clean (an empty store): between the window's request for the shown tab's end and its answer, at
//   most one answer of the background comes; once the other tabs' ends are stored and drawn in the
//   windows held for them (their `window_ready`), a switch shows
//   the tab's end in the next frame (no `loading...`); `loading...` only for a tab whose end is not
//   stored (the store reads what is shown alone, `ui.prefetch` off); never an empty transcript of a
//   session that has entries — every frame of the shown tab is `loading...` or its rows;
// - again (the store filled, two sessions grown since): the shown tab's end comes from the store —
//   its hub never reads it — and from the hub only the entries the grown ones gained.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { after, describe, test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { readLogs } from "#hub/log-files.ts";
import type { LogRecord } from "#protocol/log.ts";
import { ProductTui } from "#testkit/drivers/product.ts";
import { generateSession, type GeneratedSession } from "#testkit/fixtures/sessions.ts";
import { createStandHome, type StandHome } from "#testkit/stand/stand.ts";
import { openTabs } from "#testkit/stand/workspace.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

/** The sessions no tab shows: 60 of 40 turns with a tool's output of ~29 KB each, ~70 MB — hundreds of the background's pages. */
const BACKGROUND = 60;
const BACKGROUND_TURNS = 40;
const OUTPUT_BYTES = 29 * 1024;

/** The tabs: four of 400 turns with outputs; the window starts on the second (tabs on both sides of it). */
const TABS = 4;
const TAB_TURNS = 400;
const SHOWN = 1;

/** The page P0 asks for (client/store/planner.ts PAGES): what tells the shown tab's request. */
const P0_ENTRIES = 1000;

/** The entries of a tab's end the store holds when its window is ready (planner.ts READY_ENTRIES). */
const READY_ENTRIES = 300;

type Tab = { label: string; name: string; session: GeneratedSession };
type Stand = { home: StandHome; tabs: Tab[]; background: GeneratedSession[] };

/** A home of the background's sessions and the tabs (the most recent), the tabs in its workspace; the client's settings as given, its log at debug (its requests in it). */
function largeHome(settings: Record<string, string>): Stand {
  const home = createStandHome();
  const background = Array.from({ length: BACKGROUND }, (_, index) => generateSession(home, { label: `bg${index}`, turns: BACKGROUND_TURNS, outputBytes: OUTPUT_BYTES, seed: index + 1 }));
  const tabs = Array.from({ length: TABS }, (_, index) => {
    const name = `tab ${index + 1}`;
    return { label: `t${index + 1}`, name, session: generateSession(home, { label: `t${index + 1}`, name, turns: TAB_TURNS, outputBytes: OUTPUT_BYTES, seed: 1_000 + index }) };
  });
  openTabs(
    home,
    tabs.map((tab) => tab.session),
  );
  mkdirSync(dirname(home.layout.clientSettings), { recursive: true });
  writeFileSync(home.layout.clientSettings, `${JSON.stringify({ "log.level": "debug", ...settings })}\n`);
  return { home, tabs, background };
}

function tabAt(stand: Stand, index: number): Tab {
  const tab = stand.tabs[index];
  if (tab === undefined) {
    throw new Error(`no tab ${index}`);
  } else {
    return tab;
  }
}

/** A tab's last answer, as its end shows it. */
function lastAnswer(tab: Tab): string {
  return `${tab.label} answer ${TAB_TURNS - 1}:`;
}

/** What a frame shows in the transcript's place: `loading...`, the rows of these tabs (by their labels), or nothing of either. */
type Shown = { kind: "loading" } | { kind: "rows"; labels: Set<string> } | { kind: "empty" };

function shownIn(frame: string): Shown {
  const labels = new Set([...frame.matchAll(/\b(t\d) (?:question|answer|output) \d+/g)].map((match) => match[1] ?? ""));
  if (frame.includes("loading...")) {
    return { kind: "loading" };
  } else if (labels.size > 0) {
    return { kind: "rows", labels };
  } else {
    return { kind: "empty" };
  }
}

/** The frames from the first that shows the window's tabs in its lane (the workspace come): each `loading...` or a tab's rows, never an empty transcript. */
function neverEmpty(stand: Stand, frames: readonly string[], window: string): void {
  const names = stand.tabs.map((tab) => tab.name);
  const start = frames.findIndex((frame) => names.every((name) => frame.includes(name)));
  assert.ok(start !== -1, `${window}: no frame shows the tabs`);
  for (const [index, frame] of frames.slice(start).entries()) {
    assert.notEqual(shownIn(frame).kind, "empty", `${window}: frame ${start + index} shows an empty transcript:\n${frame}`);
  }
}

/** The window's own records (its process's), in their order. */
function windowLog(stand: Stand, tui: ProductTui): LogRecord[] {
  return readLogs(stand.home.layout.log, { sources: ["tui"] }).filter((record) => record.pid === tui.pid);
}

/** journal_read as the hub logged it, by the request's id: its arguments. */
type ReadArgs = { file: string; from: number; to: number; limit?: { entries: number; bytes: number } };

function hubReads(records: readonly LogRecord[]): Map<string, ReadArgs> {
  return new Map(records.filter((record) => record.event === "op" && record.op === "journal_read").map((record) => [String(record.req), record.args as ReadArgs]));
}

/** Whether the window's store holds a journal's last entries: its pages read (`journal_sync`, logged once stored) cover them. */
function endStored(records: readonly LogRecord[], file: string, count: number): boolean {
  const held = new Set<number>();
  for (const record of records) {
    if (record.event === "journal_sync" && record.file === file && typeof record.from === "number" && typeof record.read === "number") {
      for (let n = record.from; n < record.from + record.read; n += 1) {
        held.add(n);
      }
    } else {
      // another record
    }
  }
  for (let n = Math.max(1, count - READY_ENTRIES + 1); n <= count; n += 1) {
    if (!held.has(n)) {
      return false;
    } else {
      // held
    }
  }
  return true;
}

/** Whether the window holds a journal's window ready: of its records of that window (held, ready, let go), the last says ready. */
function windowReady(records: readonly LogRecord[], file: string): boolean {
  const last = records.filter((record) => (record.event === "window_held" || record.event === "window_ready" || record.event === "window_released") && record.file === file).at(-1);
  return last?.event === "window_ready";
}

/** How many sessions the window's reading made whole so far (its stretches' `reading_settled`). */
function madeWhole(records: readonly LogRecord[]): number {
  return records.filter((record) => record.event === "reading_settled").reduce((sum, record) => sum + (typeof record.sessions === "number" ? record.sessions : 0), 0);
}

/** Where a switch's frames are: the tab before (drawn before the key was taken), `loading...`, the new tab's end. */
const PHASES = ["before", "loading", "end"] as const;

/**
 * A switch to `to` from `from` (tabs.next) while the background is read: the window waits on nothing
 * but its reading. The frames after the key show `from`'s rows (drawn before the key was taken),
 * then `to`'s end, in this order and nothing else; `loading` says whether `loading...` may come
 * between them (`to`'s end not stored).
 */
async function switchTo(tui: ProductTui, from: Tab, to: Tab, loading: boolean): Promise<{ loadingFrames: number }> {
  const before = tui.frames().length;
  await tui.act("tabs.next", ["reading"]);
  await tui.waitForText((text) => text.includes(lastAnswer(to)));
  await tui.settleWaitingOn(["reading"]);
  const frames = tui.frames().slice(before);
  // what each frame showed, for a failure's report: `loading...`, the tabs whose rows, the last of them
  const sequence = frames
    .map((frame, index) => {
      const shown = shownIn(frame);
      const last = [...frame.matchAll(/\b(t\d) (?:question|answer) (\d+)/g)].at(-1);
      return `${index}: ${shown.kind === "rows" ? `${[...shown.labels].join("+")} to ${last?.[1] ?? ""} ${last?.[2] ?? ""}` : shown.kind}`;
    })
    .join("; ");
  let phase = 0;
  let loadingFrames = 0;
  for (const [index, frame] of frames.entries()) {
    const shown = shownIn(frame);
    let at: number;
    if (shown.kind === "rows" && shown.labels.has(to.label) && frame.includes(lastAnswer(to))) {
      at = PHASES.indexOf("end");
    } else if (shown.kind === "loading" && loading) {
      at = PHASES.indexOf("loading");
      loadingFrames += 1;
    } else if (shown.kind === "rows" && shown.labels.has(from.label) && !shown.labels.has(to.label)) {
      at = PHASES.indexOf("before");
    } else {
      assert.fail(`frame ${index} after the switch from ${from.name} to ${to.name}: neither ${from.name}'s rows nor ${to.name}'s end${loading ? " nor loading..." : ""} (the frames: ${sequence}):\n${frame}`);
    }
    assert.ok(at >= phase, `frame ${index} after the switch from ${from.name} to ${to.name}: ${PHASES[at]} after ${PHASES[phase]} (the frames: ${sequence}):\n${frame}`);
    phase = at;
  }
  assert.ok(frames.some((frame) => frame.includes(lastAnswer(to))), `${to.name}'s end drawn after the switch`);
  return { loadingFrames };
}

describe("a start on a large home", { skip }, () => {
  const stands: Stand[] = [];
  const tuis: ProductTui[] = [];
  after(async () => {
    for (const tui of tuis) {
      await tui.stop();
    }
    for (const stand of stands) {
      if (process.env.HARNESS_KEEP_HOMES === "1") {
        process.stderr.write(`kept: ${stand.home.root}\n`);
      } else {
        stand.home.remove();
      }
    }
  });

  test("clean: the shown tab's end before the background, a switch to a stored end at once, never an empty transcript; again: the end from the store, only what grew from the hub", async (t) => {
    const stand = largeHome({});
    stands.push(stand);
    const shown = tabAt(stand, SHOWN);
    const start = async (): Promise<ProductTui> => {
      const tui = await ProductTui.start({ bundle: bundle ?? "", home: stand.home, args: ["--session", shown.session.id], frames: true });
      tuis.push(tui);
      return tui;
    };

    // clean: the shown tab's end, asked first of every page of it (P0's page, to its last entry). Its
    // end is past every generated entry: the shown tab's agent writes entries of its own as it starts,
    // told to the window before its first read or after it, whichever comes first under load
    const tui = await start();
    await tui.waitForText((text) => text.includes(lastAnswer(shown)));
    let request: { req: string; at: number } | undefined;
    let answered = -1;
    await until(() => {
      const records = windowLog(stand, tui);
      const reads = hubReads(readLogs(stand.home.layout.log, { sources: ["hub"] }));
      const at = records.findIndex((record) => {
        const args = record.event === "req" && record.op === "journal_read" ? reads.get(String(record.req)) : undefined;
        return args !== undefined && args.file === shown.session.path && args.limit?.entries === P0_ENTRIES && args.to > shown.session.entries;
      });
      request = at !== -1 ? { req: String(records[at]?.req), at } : undefined;
      answered = request !== undefined ? records.findIndex((record) => record.event === "res" && record.req === request?.req) : -1;
      return answered !== -1;
    }, "the window's request for the shown tab's end, answered (its log and its hub's)");
    {
      const records = windowLog(stand, tui);
      const reads = hubReads(readLogs(stand.home.layout.log, { sources: ["hub"] }));
      const end = reads.get(request?.req ?? "");
      t.diagnostic(`the shown tab's end read: from ${end?.from}, to ${end?.to}; generated entries ${shown.session.entries}`);
      const between = records.slice((request?.at ?? 0) + 1, answered).filter((record) => record.event === "res" && record.op === "journal_read" && reads.get(String(record.req))?.file !== shown.session.path);
      assert.ok(between.length <= 1, `between the request for the shown tab's end and its answer, ${between.length} answers of other journals: ${JSON.stringify(between.map((record) => reads.get(String(record.req))))}`);
    }

    // the other tabs' ends stored and drawn in their windows, the background still read: each switch
    // shows the tab's end in its next frame
    const others = stand.tabs.filter((tab) => tab !== shown);
    await until(() => {
      const records = windowLog(stand, tui);
      return others.every((tab) => endStored(records, tab.session.path, tab.session.entries) && windowReady(records, tab.session.path));
    }, "the other tabs' ends stored, their windows ready");
    const order = [tabAt(stand, 2), tabAt(stand, 3), tabAt(stand, 0)];
    let from = shown;
    for (const to of order) {
      await switchTo(tui, from, to, false);
      from = to;
    }

    // everything read: the window quits, its store closed
    const files = stand.background.length + stand.tabs.length;
    await until(() => madeWhole(windowLog(stand, tui)) >= files, "every session made whole in the window's store");
    await tui.settle();
    const clean = [...tui.frames()];
    assert.equal(await tui.quit(), 0);

    // two sessions grow while no window is open: a tab and one of the background
    const grown = [tabAt(stand, 2).session, stand.background[0]].flatMap((session) => (session !== undefined ? [session] : []));
    // their counts as the files hold them now (a tab's agent wrote entries of its own after the generated ones)
    const counts = new Map(grown.map((session) => [session.path, SessionManager.open(session.path).getEntries().length]));
    for (const session of grown) {
      const manager = SessionManager.open(session.path);
      for (const turn of [TAB_TURNS, TAB_TURNS + 1]) {
        manager.appendMessage({ role: "user", content: [{ type: "text", text: `late question ${turn}` }], timestamp: Date.now() });
        manager.appendMessage({
          role: "assistant",
          content: [{ type: "text", text: `late answer ${turn}` }],
          api: "openai-completions",
          provider: "scenario",
          model: "scripted",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop",
          timestamp: Date.now(),
        });
      }
    }

    // again: the end from the store; from the hub, the grown journals' new entries alone
    const again = await start();
    await again.waitForText((text) => text.includes(lastAnswer(shown)));
    await again.act("tabs.next");
    await again.waitForText((text) => text.includes(`late answer ${TAB_TURNS + 1}`));
    await again.settle();
    // the window's records reach the log through its hub: its reading settled among them
    await until(() => windowLog(stand, again).some((record) => record.event === "reading_settled"), "the window's reading settled, in the log");
    // what the hub (held by this window) answered on this window's connections
    const connections = new Set(windowLog(stand, again).flatMap((record) => (typeof record.connection === "string" ? [record.connection] : [])));
    assert.ok(connections.size > 0, "the window's connections in its log");
    const hub = readLogs(stand.home.layout.log, { sources: ["hub"] }).filter((record) => typeof record.connection === "string" && connections.has(record.connection));
    const reads = [...hubReads(hub).values()];
    assert.ok(!reads.some((read) => read.file === shown.session.path), `the shown tab's journal read from its hub: ${JSON.stringify(reads.filter((read) => read.file === shown.session.path))}`);
    for (const read of reads) {
      const count = counts.get(read.file);
      assert.ok(count !== undefined && read.from > count, `read from the hub, not what grew: ${JSON.stringify(read)}`);
    }

    // neither window's frames ever showed an empty transcript
    neverEmpty(stand, clean, "the clean start");
    neverEmpty(stand, again.frames(), "the start again");
  });

  test("loading... only for a tab whose end is not stored: the store reads what is shown alone (ui.prefetch off)", async () => {
    const stand = largeHome({ "ui.prefetch": "off" });
    stands.push(stand);
    const shown = tabAt(stand, SHOWN);
    const tui = await ProductTui.start({ bundle: bundle ?? "", home: stand.home, args: ["--session", shown.session.id], frames: true });
    tuis.push(tui);
    await tui.waitForText((text) => text.includes(lastAnswer(shown)));
    await tui.settle();
    const next = tabAt(stand, SHOWN + 1);
    assert.ok(!endStored(windowLog(stand, tui), next.session.path, next.session.entries), "the next tab's end not read before it is shown");
    const { loadingFrames } = await switchTo(tui, shown, next, true);
    assert.ok(loadingFrames > 0, `${next.name}'s end not stored: loading... before it`);
    await tui.settle();
    neverEmpty(stand, tui.frames(), "the start reading what is shown");
  });
});
