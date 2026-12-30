// The transcript's view (transcript.ts) holds what the model's window holds: a block whose item leaves
// the window lets everything drawn go, its height kept for the scroll's geometry, and comes back drawn
// anew, the same; until the window is ready the transcript is one line, `loading...`, in muted.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { TUI } from "@earendil-works/pi-tui";
import { AgentModel } from "#client/model/agent-model.ts";
import { drawJournal } from "#testkit/store.ts";
import { FakeDiagramChannel } from "#testkit/fakes/diagram-channel.ts";
import { setPlaceholders } from "./kitty-placeholders.ts";
import { Diagrams, type DiagramSettings } from "./mermaid.ts";
import { getTheme } from "./pi-internals.ts";
import { Renderers } from "./presentation.ts";
import { TranscriptView } from "./transcript.ts";

before(async () => {
  const { initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
});

/** The diagrams of a view over a faked thread; `redrawn` told when the view draws blocks again for them. */
function diagramsOf(channel: FakeDiagramChannel, settings: DiagramSettings, redraw: () => TranscriptView | undefined, redrawn: () => void = () => undefined): Diagrams {
  return new Diagrams({
    channel,
    settings: () => settings,
    theme: getTheme,
    colors: () => ({ colors: { background: "#000000", text: "#ffffff", border: "#888888", fill: "#222222", line: "#00aaff", accent: "#00aaff" }, key: "dark" }),
    cell: () => ({ widthPx: 9, heightPx: 18 }),
    pad: () => 1,
    redraw: (owners) => {
      redraw()?.redrawDiagrams(owners);
      redrawn();
    },
    note: () => undefined,
  });
}

/** A transcript view over a terminal that keeps nothing (or `write`s), its scroll view `rows` high. */
async function transcriptView(rows: number, diagrams?: Diagrams, write: (data: string) => void = () => undefined): Promise<TranscriptView> {
  const { getMarkdownTheme } = await import("@earendil-works/pi-coding-agent");
  const tui = { terminal: { write }, requestRender: () => undefined } as unknown as TUI;
  const view = new TranscriptView(tui, getTheme, new Renderers(), "/", {
    markdownTheme: () => getMarkdownTheme(),
    outputPad: () => 1,
    transformers: () => [],
    diagrams: diagrams ?? diagramsOf(new FakeDiagramChannel(), { mode: "off", source: false, images: false }, () => undefined),
    tools: () => ({ showImages: false, imageWidthCells: 60, outputPad: 1 }) as never,
    openLink: () => undefined,
    sight: () => undefined,
  });
  view.attach({ height: () => rows, place: () => undefined });
  return view;
}

/** A conversation of `pairs` questions and answers, as pi writes it; the last answer `last` if given. */
function conversation(pairs: number, last?: string): unknown[] {
  return Array.from({ length: pairs }, (_, index) => [
    { type: "message", id: `q${index}`, message: { role: "user", content: `question ${index}`, timestamp: 2 * index } },
    { type: "message", id: `a${index}`, message: { role: "assistant", content: [{ type: "text", text: index === pairs - 1 && last !== undefined ? last : `answer ${index}` }], stopReason: "stop", timestamp: 2 * index + 1 } },
  ]).flat();
}

test("a block lives while its item is in the window: gone with it, its height kept; back, drawn anew the same", async () => {
  const model = new AgentModel("");
  const source = await drawJournal(model, conversation(400));
  // a key waited for: the window around its entry (else the window drawn whole at first covers every sight)
  const end = { from: 790, to: 799, following: true, wanted: "a399" };
  source.want(end);
  const view = await transcriptView(20);
  view.show(model);
  const drawnFirst = view.render(80);
  const key = "a399";
  const height = view.heightOf(key);
  assert.ok(height !== undefined && height > 0, "the last answer drawn");
  assert.ok(view.heldBlocks().includes(key));
  const lines = drawnFirst.slice(-height);

  // the window at the start: the end's blocks go whole, their heights stay
  source.want({ from: 0, to: 9, following: false, wanted: "q0" });
  view.sync();
  assert.equal(model.items.some((item) => item.key === key), false, "out of the model's window");
  assert.equal(view.heldBlocks().includes(key), false, "nothing drawn of it kept");
  assert.ok(view.heldBlocks().length <= model.items.length, "no block beyond the window's items");
  assert.equal(view.heightOf(key), height, "its height kept");

  // back at the end: drawn anew, the same lines
  source.want(end);
  view.sync();
  assert.equal(view.heldBlocks().includes(key), false, "not drawn until seen");
  const draws = view.blockDraws;
  const drawnAgain = view.render(80);
  assert.ok(view.blockDraws > draws, "drawn anew");
  assert.ok(view.heldBlocks().includes(key));
  assert.deepEqual(drawnAgain.slice(-height), lines);
});

test("a window not ready: one line, `loading...` in muted, nothing else", async () => {
  const model = new AgentModel("");
  const view = await transcriptView(20);
  view.show(model);
  const lines = view.render(40);
  assert.equal(lines.length, 1);
  assert.ok(lines[0]?.includes(getTheme().fg("muted", "loading...")), JSON.stringify(lines[0]));
  assert.equal(view.height, 1);
  assert.deepEqual(view.heldBlocks(), []);
});

test("a Mermaid block: its answer draws it again, as an image; it leaves the window: its request dropped, its image let go and deleted", async () => {
  setPlaceholders(true);
  try {
    const channel = new FakeDiagramChannel();
    const written: string[] = [];
    let view: TranscriptView | undefined;
    let redrawn: () => void = () => undefined;
    const diagrams = diagramsOf(channel, { mode: "streaming", source: false, images: true }, () => view, () => redrawn());
    view = await transcriptView(20, diagrams, (data) => written.push(data));
    const model = new AgentModel("");
    const fence = ["```mermaid", "flowchart LR", "  A[Client] --> B[Hub]", "```"].join("\n");
    const source = await drawJournal(model, conversation(400, `the flow:\n\n${fence}`));
    const end = { from: 790, to: 799, following: true, wanted: "a399" };
    source.want(end);
    view.show(model);
    assert.ok(view.render(80).some((line) => line.includes("A[Client] --> B[Hub]")), "its code until its drawing comes");
    const request = channel.last;
    assert.equal(request.as, "png");

    // the answer: the block drawn again, its image's cells in sight, its data sent
    const drawn = new Promise<void>((resolve) => (redrawn = resolve));
    channel.answer({ kind: "drawn", block: request.block, key: request.key, result: { png: "QUJD", width: 90, height: 36 } });
    await drawn;
    const lines = view.render(80);
    assert.ok(!lines.some((line) => line.includes("A[Client] --> B[Hub]")), "the code no longer");
    assert.ok(written.some((data) => data.includes("a=t,f=100")), "its data sent");

    // the window at the start: the block goes, its request with it, its image deleted
    source.want({ from: 0, to: 9, following: false, wanted: "q0" });
    view.sync();
    assert.deepEqual(channel.drops, [request.block]);
    view.render(80);
    assert.ok(written.some((data) => data.includes("a=d,d=I")), "deleted from the terminal");
    assert.equal(diagrams.waiting, false);
  } finally {
    setPlaceholders(undefined);
  }
});
