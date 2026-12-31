// The transcript's Mermaid fences through pi-tui's Markdown (mermaid.ts): what a fence shows by the
// behaviour tables (A: being written, never parsed; B: being written, a version drawn; C: ended,
// drawn; D: ended, failed), only what is ready — the thread's answer for its request, else its last
// drawing, else its code; text in the roles' colours, an image as placeholder cells shrunk to the
// width; a block gone drops its requests; the streaming block's diagrams go on with its item's.
// The thread is faked; its answers are the engine's own (client/diagrams/mermaid.ts).

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import { prepare, text as drawText, type StyledRun } from "#client/diagrams/mermaid.ts";
import { FakeDiagramChannel } from "#testkit/fakes/diagram-channel.ts";
import type { DiagramDrawing, DiagramRequest } from "./diagram-client.ts";
import { KittyPlaceholders, PLACEHOLDER } from "./kitty-placeholders.ts";
import { Diagrams, type DiagramOwner, type DiagramSettings } from "./mermaid.ts";
import { getTheme } from "./pi-internals.ts";

/** pi's Markdown theme, once pi's theme is loaded. */
let markdownTheme: MarkdownTheme | undefined;

before(async () => {
  const { getMarkdownTheme, initTheme } = await import("@earendil-works/pi-coding-agent");
  initTheme("dark");
  markdownTheme = getMarkdownTheme();
  await prepare();
});

const FLOW = ["```mermaid", "flowchart LR", "  A[Client] --> B[Hub]", "```"].join("\n");
const BROKEN = ["```mermaid", "flowchart LR", "  A[Cli", "```"].join("\n");

/** A window's diagrams over a faked thread: its settings to change, the blocks it drew again. */
class Stand {
  readonly channel = new FakeDiagramChannel();
  settings: DiagramSettings = { mode: "streaming", source: false, images: false };
  readonly notes: string[] = [];
  private redrawn: (() => void)[] = [];
  readonly diagrams = new Diagrams({
    channel: this.channel,
    settings: () => this.settings,
    theme: getTheme,
    colors: () => ({ colors: { background: "#000000", text: "#ffffff", border: "#888888", fill: "#222222", line: "#00aaff", accent: "#00aaff" }, key: "dark" }),
    cell: () => ({ widthPx: 9, heightPx: 18 }),
    pad: () => 1,
    redraw: () => {
      const waiting = this.redrawn;
      this.redrawn = [];
      for (const resolve of waiting) {
        resolve();
      }
    },
    note: (event, fields) => this.notes.push(`${event} ${JSON.stringify(fields)}`),
  });

  /** A block's text drawn by pi-tui's Markdown at `width`: as the message's component draws it. */
  draw(owner: DiagramOwner, markdown: string, live: boolean, width = 60): readonly string[] {
    const transformer = this.diagrams.transformer(owner, () => [markdown]);
    const component = new Markdown(markdown, 1, 0, markdownTheme ?? assert.fail("pi's theme loaded first"), undefined, {
      transform: (text: string, available: number) => transformer(text, { messageType: "assistant", isStreaming: live, availableWidth: available }),
    });
    return component.render(width);
  }

  /** The next time the diagrams ask for their blocks to be drawn again. */
  redraw(): Promise<void> {
    return new Promise((resolve) => this.redrawn.push(resolve));
  }

  /** The last request answered by the engine (text), or with `drawing`; drawn again after it. */
  async answer(drawing?: DiagramDrawing, request: DiagramRequest = this.channel.last): Promise<void> {
    const redrawn = this.redraw();
    const result = drawing ?? drawText(request.src, { width: request.width, charset: request.charset, live: request.live });
    this.channel.answer({ kind: "drawn", block: request.block, key: request.key, result });
    await redrawn;
  }
}

function plain(lines: readonly string[]): string {
  return lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).join("\n");
}

const diagramShown = (text: string): boolean => text.includes("Client") && text.includes("Hub") && text.includes("─");
const codeShown = (text: string): boolean => text.includes("A[Client] --> B[Hub]");

test("streaming: the code until a version is drawn (A); then the diagram while it is written (B); at the end the final one (C)", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  const a = plain(stand.draw(owner, FLOW, true));
  assert.ok(codeShown(a) && !diagramShown(a), a);
  assert.equal(stand.channel.requests.length, 1);
  assert.equal(stand.channel.last.live, true);
  assert.equal(stand.channel.last.as, "text");
  assert.equal(stand.diagrams.waiting, true, "an answer to come");

  // drawn again before it came: asked once
  stand.draw(owner, FLOW, true);
  assert.equal(stand.channel.requests.length, 1, "the same request is not asked again");

  await stand.answer();
  assert.equal(stand.diagrams.waiting, false);
  const b = plain(stand.draw(owner, FLOW, true));
  assert.ok(diagramShown(b) && !codeShown(b), b);

  // ended: asked as final; until it comes, what was there
  const ending = plain(stand.draw(owner, FLOW, false));
  assert.equal(stand.channel.last.live, false);
  assert.ok(diagramShown(ending) && !codeShown(ending), ending);
  await stand.answer();
  const c = plain(stand.draw(owner, FLOW, false));
  assert.ok(diagramShown(c) && !codeShown(c), c);
  assert.equal(stand.channel.requests.length, 2);
});

test("with its source: the code, then the diagram (B, C); the code alone until one is drawn (A)", async () => {
  const stand = new Stand();
  stand.settings = { mode: "streaming", source: true, images: false };
  const owner: DiagramOwner = {};
  const a = plain(stand.draw(owner, FLOW, true));
  assert.ok(codeShown(a) && !diagramShown(a), a);
  await stand.answer();
  const b = plain(stand.draw(owner, FLOW, true));
  assert.ok(codeShown(b) && diagramShown(b), b);
  assert.ok(b.indexOf("A[Client]") < b.indexOf("─"), "the code above its diagram");
  stand.draw(owner, FLOW, false);
  await stand.answer();
  const c = plain(stand.draw(owner, FLOW, false));
  assert.ok(codeShown(c) && diagramShown(c), c);
});

test("a source that does not parse: its code while written, no failure's line; at the end its code and the failure's line, muted (D)", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  // wide: the failure's line on one line
  stand.draw(owner, BROKEN, true, 200);
  await stand.answer();
  const live = stand.draw(owner, BROKEN, true, 200);
  assert.ok(plain(live).includes("A[Cli"));
  stand.draw(owner, BROKEN, false, 200);
  const failure = drawText(stand.channel.last.src, { width: 198, charset: "unicode", live: false });
  assert.ok("failure" in failure);
  await stand.answer();
  const ended = stand.draw(owner, BROKEN, false, 200);
  assert.ok(plain(ended).includes("A[Cli"));
  assert.ok(ended.some((line) => line.includes(getTheme().fg("muted", failure.failure))), "the failure's line, muted");
  assert.ok(plain(ended).indexOf("A[Cli") < plain(ended).indexOf(failure.failure), "under the code");
  assert.ok(!plain(live).includes(failure.failure), "no failure's line while written");
});

test("final: the code while written and nothing asked; the diagram once it ended. off: the code, nothing asked", async () => {
  const stand = new Stand();
  stand.settings = { mode: "final", source: false, images: false };
  const owner: DiagramOwner = {};
  const live = plain(stand.draw(owner, FLOW, true));
  assert.ok(codeShown(live));
  assert.equal(stand.channel.requests.length, 0);
  stand.draw(owner, FLOW, false);
  await stand.answer();
  assert.ok(diagramShown(plain(stand.draw(owner, FLOW, false))));

  const off = new Stand();
  off.settings = { mode: "off", source: true, images: true };
  assert.ok(codeShown(plain(off.draw({}, FLOW, false))));
  assert.equal(off.channel.requests.length, 0);
});

test("a new width: asked again, the diagram at the old width shown until it comes; an older request's answer is the last drawing only", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  stand.draw(owner, FLOW, false, 60);
  await stand.answer();
  const wide = stand.channel.last;
  stand.draw(owner, FLOW, false, 40);
  const narrow = stand.channel.last;
  assert.notEqual(narrow.key, wide.key);
  assert.equal(narrow.width, 38, "the Markdown's width, its pad taken");
  assert.ok(diagramShown(plain(stand.draw(owner, FLOW, false, 40))), "what was there");

  // the source grew meanwhile: the answer for the narrow request comes after it is no longer the latest
  const grown = ["```mermaid", "flowchart LR", "  A[Client] --> B[Hub]", "  B --> C[Agent]", "```"].join("\n");
  stand.draw(owner, grown, false, 40);
  const latest = stand.channel.last;
  await stand.answer(undefined, narrow);
  assert.equal(stand.diagrams.waiting, true, "the latest still to come");
  const shown = plain(stand.draw(owner, grown, false, 40));
  assert.ok(diagramShown(shown) && !shown.includes("Agent"), shown);
  await stand.answer(undefined, latest);
  assert.ok(plain(stand.draw(owner, grown, false, 40)).includes("Agent"));
});

test("text in the roles' colours: borders borderMuted, labels text, connectors accent", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  stand.draw(owner, FLOW, false);
  const request = stand.channel.last;
  const drawn = drawText(request.src, { width: request.width, charset: "unicode", live: false });
  assert.ok("rows" in drawn);
  await stand.answer(drawn);
  const lines = stand.draw(owner, FLOW, false).join("\n");
  const theme = getTheme();
  for (const [role, color] of [
    ["border", "borderMuted"],
    ["label", "text"],
    ["connector", "accent"],
  ] as const) {
    const run: StyledRun | undefined = drawn.rows.flat().find((candidate) => candidate.role === role && candidate.text.trim() !== "");
    assert.ok(run !== undefined, `a ${role} run`);
    assert.ok(lines.includes(theme.fg(color, run.text)), `${role} in ${color}`);
  }
});

test("as an image: a PNG asked at the cell's scale, its cells by its size, shrunk to the width, made placeholder cells for the block", async () => {
  const stand = new Stand();
  stand.settings = { mode: "streaming", source: false, images: true };
  const owner: DiagramOwner = {};
  stand.draw(owner, FLOW, false);
  assert.equal(stand.channel.last.as, "png");
  assert.equal(stand.channel.last.scale, 1);
  // 90×36 pixels: 10 columns, 2 rows of 9×18 cells
  await stand.answer({ png: "QUJD", width: 90, height: 36 });
  const written: string[] = [];
  const asked: string[] = [];
  const placeholders = new KittyPlaceholders(
    (sequence) => written.push(sequence),
    (key) => {
      asked.push(key);
      return stand.diagrams.png(key);
    },
  );
  const drawn = stand.draw(owner, FLOW, false);
  const lines = placeholders.lines(owner, drawn);
  const cells = lines.filter((line) => line.includes(PLACEHOLDER));
  assert.equal(cells.length, 2, "its rows");
  assert.equal([...(cells[0] ?? "").replace(/\x1b\[[0-9;]*m/g, "")].filter((char) => char === PLACEHOLDER).length, 10);
  assert.ok((cells[0] ?? "").replace(/\x1b\[[0-9;]*m/g, "").startsWith("\u00a0"), "after the message's pad");
  assert.equal(placeholders.imagesHeld, 1);
  placeholders.show(lines);
  assert.ok(written.join("").includes(";QUJD"), "its data sent");

  // keyed: the drawn line names the PNG, carries none of it — nothing to concatenate or hash at a draw
  const key = keyOf(drawn);
  assert.ok(key !== undefined && /^d\d+$/.test(key), `a keyed line: ${JSON.stringify(drawn)}`);
  assert.ok(!drawn.join("").includes("QUJD"), "no data in the lines");
  assert.equal(stand.diagrams.png(key), "QUJD");
  placeholders.lines(owner, stand.draw(owner, FLOW, false));
  assert.deepEqual(asked, [key], "its data asked once");
  assert.equal(placeholders.imagesHeld, 1);

  // the same PNG answered anew (the stream ended, the SVG the same): the same key, not sent again
  stand.draw(owner, FLOW, true);
  await stand.answer({ png: "QUJD", width: 90, height: 36 });
  assert.equal(keyOf(stand.draw(owner, FLOW, true)), key);

  // wider than the transcript: shrunk to its width, its rows in proportion; another PNG another key, the old let go
  await stand.answer({ png: "REVG", width: 900, height: 360 });
  const wide = stand.draw(owner, FLOW, true, 40);
  const shrunk = placeholders.lines(owner, wide).filter((line) => line.includes(PLACEHOLDER));
  assert.equal([...(shrunk[0] ?? "").replace(/\x1b\[[0-9;]*m/g, "")].filter((char) => char === PLACEHOLDER).length, 38);
  assert.equal(shrunk.length, 8);
  const wideKey = keyOf(wide);
  assert.ok(wideKey !== undefined && wideKey !== key);
  assert.equal(stand.diagrams.png(key), undefined, "the old PNG let go");
  assert.equal(stand.diagrams.png(wideKey), "REVG");

  // the block gone: its PNG let go
  stand.diagrams.release(owner);
  assert.equal(stand.diagrams.png(wideKey), undefined);
  placeholders.release(owner);
});

/** The key of the keyed transmission among a block's lines. */
function keyOf(lines: readonly string[]): string | undefined {
  return /\x1b_Ga=T,f=100,q=2,c=\d+,r=\d+,harness=([^\x1b,;]+)\x1b\\/.exec(lines.join("\n"))?.[1];
}

test("a block gone: its fences' requests dropped, an answer after it ignored; nothing waited on", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  stand.draw(owner, FLOW, false);
  const request = stand.channel.last;
  stand.diagrams.release(owner);
  assert.deepEqual(stand.channel.drops, [request.block]);
  assert.equal(stand.diagrams.waiting, false);
  assert.equal(owner.diagrams, undefined, "its drawings let go");
  stand.channel.answer({ kind: "drawn", block: request.block, key: request.key, result: { rows: [], columns: 0 } });
  assert.equal(stand.diagrams.waiting, false, "nothing to draw again");
});

test("the streaming block become its item's: the item's block shows the last diagram until its final one comes; the streaming block's going drops nothing", async () => {
  const stand = new Stand();
  const live: DiagramOwner = {};
  stand.draw(live, FLOW, true);
  await stand.answer();
  const item: DiagramOwner = {};
  stand.diagrams.handOver(live, item);
  stand.diagrams.release(live);
  assert.deepEqual(stand.channel.drops, []);
  const ended = plain(stand.draw(item, FLOW, false));
  assert.ok(diagramShown(ended) && !codeShown(ended), ended);
  assert.equal(stand.channel.last.live, false);
});

test("the thread failed: told once, every block its code, nothing waited on", async () => {
  const stand = new Stand();
  const owner: DiagramOwner = {};
  stand.draw(owner, FLOW, false);
  const redrawn = stand.redraw();
  stand.channel.answer({ kind: "failed", reason: "the diagrams' thread ended (code 1)" });
  await redrawn;
  assert.equal(stand.diagrams.waiting, false);
  assert.deepEqual(stand.notes, [`client_diagrams_failed ${JSON.stringify({ reason: "the diagrams' thread ended (code 1)" })}`]);
  assert.ok(codeShown(plain(stand.draw(owner, FLOW, false))));
  assert.equal(stand.channel.requests.length, 1, "nothing asked any more");
});
