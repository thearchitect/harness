// The transcript's view (transcript.ts) holds what the model's window holds: a block whose item leaves
// the window lets everything drawn go, its height kept for the scroll's geometry, and comes back drawn
// anew, the same; until the window is ready the transcript is one line, `loading...`, in muted. A
// running call's clock ticks only while it runs: its agent gone, its run settled unanswered or its row
// let go, it stops.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { getCapabilities, resetCapabilitiesCache, setCapabilities, type TUI } from "@earendil-works/pi-tui";
import { AgentModel } from "#client/model/agent-model.ts";
import { drawJournal } from "#testkit/store.ts";
import { FakeDiagramChannel } from "#testkit/fakes/diagram-channel.ts";
import { FakeImageChannel } from "#testkit/fakes/image-channel.ts";
import { jpeg } from "#testkit/fixtures/jpeg.ts";
import { TranscriptImages } from "./images.ts";
import { setPlaceholders } from "./kitty-placeholders.ts";
import { Diagrams, type DiagramSettings } from "./mermaid.ts";
import { getTheme } from "./pi-internals.ts";
import { loadRenderers, Renderers } from "./presentation.ts";
import { TranscriptView } from "./transcript.ts";
import { visibleText } from "./search-paint.ts";
import type { TranscriptSource } from "#client/model/transcript-source.ts";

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

/** A transcript view over a terminal that keeps nothing (or `write`s), its scroll view `rows` high; tools drawn by `renderers` (none: pi's generic rows). */
async function transcriptView(rows: number, diagrams?: Diagrams, write: (data: string) => void = () => undefined, images?: TranscriptImages, renderers: Renderers = new Renderers()): Promise<TranscriptView> {
  const { getMarkdownTheme } = await import("@earendil-works/pi-coding-agent");
  const tui = { terminal: { write }, requestRender: () => undefined } as unknown as TUI;
  const view = new TranscriptView(tui, getTheme, renderers, "/", {
    markdownTheme: () => getMarkdownTheme(),
    outputPad: () => 1,
    transformers: () => [],
    diagrams: diagrams ?? diagramsOf(new FakeDiagramChannel(), { mode: "off", source: false, images: false }, () => undefined),
    images: images ?? new TranscriptImages({ channel: new FakeImageChannel(), redraw: () => undefined, note: () => undefined, fallback: (text) => text }),
    tools: () => ({ showImages: images !== undefined, imageWidthCells: 60, outputPad: 1 }) as never,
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
    assert.ok(written.some((data) => data.includes("a=t,f=100") && data.includes(";QUJD")), "its data sent, by its key (the view's keyed lookup reaches the diagrams')");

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

test("a tool's JPEG in kitty: pi's row without it; its place empty, then its placeholder, then its PNG, the block's height the same throughout; nothing transcoded here", async () => {
  setCapabilities({ ...getCapabilities(), images: "kitty" });
  setPlaceholders(true);
  try {
    const channel = new FakeImageChannel();
    const written: string[] = [];
    let view: TranscriptView | undefined;
    const images = new TranscriptImages({ channel, redraw: (owners) => view?.redrawImages(owners), note: () => undefined, fallback: (text) => text });
    view = await transcriptView(60, undefined, (data) => written.push(data), images);
    const model = new AgentModel("");
    const data = jpeg(320, 200).toString("base64");
    await drawJournal(model, [
      { type: "message", id: "q0", message: { role: "user", content: "look", timestamp: 0 } },
      { type: "message", id: "a0", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "shot.jpg" } }], stopReason: "toolUse", timestamp: 1 } },
      {
        type: "message",
        id: "r0",
        message: { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "Read image file [image/jpeg]" }, { type: "image", data, mimeType: "image/jpeg" }], isError: false, timestamp: 2 },
      },
      { type: "message", id: "a1", message: { role: "assistant", content: [{ type: "text", text: "seen" }], stopReason: "stop", timestamp: 3 } },
    ]);
    view.show(model);
    const height = (): number | undefined => view?.heightOf("a0");
    const first = view.render(80);
    const empty = height();
    assert.ok(empty !== undefined && empty > 10, `its block takes the image's rows: ${empty}`);
    assert.ok(!first.join("\n").includes("\x1b_G") && !first.join("\n").includes("[Image:"), "nothing of pi's: no transmission, no fallback text");
    assert.deepEqual(
      channel.requests.map((request) => [request.key.split("/").slice(1).join("/"), request.mimeType]),
      [["c1/0", "image/jpeg"]],
    );
    assert.deepEqual(channel.placeholders, [{ width: 320, height: 200 }]);

    // the placeholder: its cells where the image goes, its data sent
    channel.answer({ kind: "placeholder", width: 320, height: 200, png: "UExBQ0U=" });
    const placed = view.render(80);
    assert.equal(height(), empty, "the same height");
    assert.ok(placed.some((line) => line.includes("\u{10EEEE}")), "its cells");
    assert.ok(written.join("").includes(";UExBQ0U="), "the placeholder's data sent");

    // the PNG
    channel.answer({ kind: "png", key: channel.requests[0]?.key ?? "", seq: 0, png: "SU1BR0U=", width: 320, height: 200, from: "transcoded", ms: 1 });
    view.render(80);
    assert.equal(height(), empty, "the same height");
    assert.ok(written.join("").includes(";SU1BR0U="), "the image's data sent");
    assert.equal(images.waiting, false);
  } finally {
    setPlaceholders(undefined);
    resetCapabilitiesCache();
  }
});

/** The process's timers now: a running call's row ticks by one of its own (pi's clock). */
function timers(): number {
  return process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
}

const CALL = { type: "toolCall", id: "c1", name: "bash", arguments: { command: "sleep 600", timeout: 10 } };

/** A model whose agent writes an answer with a `bash` call (in its stream, or in the journal: `written`) and runs it, printing `out`. */
async function runningCall(written: boolean): Promise<{ model: AgentModel; source: TranscriptSource }> {
  const model = new AgentModel("a");
  const answer = { role: "assistant", content: [CALL], stopReason: "toolUse", timestamp: 10 };
  const source = await drawJournal(model, [...conversation(1), ...(written ? [{ type: "message", id: "call", message: answer }] : [])]);
  if (written) {
    // its answer is an item: the call's row waits for its result
  } else {
    model.apply({ type: "message_start", message: answer } as never);
  }
  model.apply({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: CALL.arguments } as never);
  model.apply({ type: "tool_execution_update", toolCallId: "c1", toolName: "bash", args: CALL.arguments, partialResult: { content: [{ type: "text", text: "out" }] } } as never);
  return { model, source };
}

/** A view that draws tools as the window does (harness's renderers: `bash`'s row with its clock). */
async function callView(): Promise<TranscriptView> {
  return transcriptView(40, undefined, undefined, undefined, await loadRenderers("/", []));
}

/** The model shown, drawn, and its call fed as the window feeds it at the agent's next record (an item's row is made at its first draw). */
function showRunning(view: TranscriptView, model: AgentModel): void {
  view.show(model);
  view.render(80);
  view.sync();
}

/** The row's time as drawn. */
function timeLine(view: TranscriptView): string | undefined {
  return view
    .render(80)
    .map((line) => visibleText(line).trim())
    .find((line) => line.startsWith("Elapsed") || line.startsWith("Took"));
}

for (const written of [false, true]) {
  test(`a running call's clock stops when its agent is gone (its row ${written ? "an item's" : "the stream's"}): its time frozen at the end, still Elapsed, nothing ticks`, async () => {
    const { model } = await runningCall(written);
    const view = await callView();
    const before = timers();
    showRunning(view, model);
    assert.match(timeLine(view) ?? "", /^Elapsed /, "it runs");
    assert.equal(timers(), before + 1, "its clock ticks");

    model.agentGone();
    view.sync();
    assert.equal(timers(), before, "its clock stopped");
    const frozen = timeLine(view);
    assert.match(frozen ?? "", /^Elapsed /, "its time as at the end, not `Took`: the call did not end");
    assert.ok(view.render(80).some((line) => visibleText(line).includes("out")), "what it printed stays");
    view.sync();
    assert.equal(timeLine(view), frozen);
    assert.equal(timers(), before, "nothing ticks again");
  });
}

test("a call whose run settled unanswered (an item's row) stops its clock as its run leaves the model", async () => {
  const { model } = await runningCall(true);
  const view = await callView();
  const before = timers();
  showRunning(view, model);
  assert.match(timeLine(view) ?? "", /^Elapsed /);
  assert.equal(timers(), before + 1, "its clock ticks");

  model.apply({ type: "agent_settled" } as never);
  assert.equal(model.tools.size, 0, "the run left the model");
  view.sync();
  assert.equal(timers(), before, "its clock stopped");
  assert.match(timeLine(view) ?? "", /^Elapsed /);
});

test("another model shown: the streaming message's calls of the one let go stop their clocks", async () => {
  const { model, source } = await runningCall(false);
  const view = await callView();
  const before = timers();
  view.show(model);
  view.render(80);
  assert.equal(timers(), before + 1, "its clock ticks");

  // its window let go (its follow ended): its blocks go with the next model shown
  source.release();
  assert.equal(model.windowHeld, false);
  view.show(new AgentModel(""));
  assert.equal(timers(), before, "its clock stopped with its row");
});
