// The diagrams' thread (diagram-worker.ts) as the window starts it: what came before the engine was
// loaded is drawn once it is — for one fence the last request only, a dropped fence never; text and
// a PNG; the same picture again is the same PNG.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { entry } from "#protocol/app-root.ts";
import type { DiagramAnswer, DiagramRequest, ToDiagrams } from "./diagram-client.ts";

const COLORS = { background: "#1e1e24", text: "#e0e0e0", border: "#5a5a6a", fill: "#18181e", line: "#89b4fa", accent: "#89b4fa" };

function request(block: string, key: string, src: string, as: "text" | "png"): DiagramRequest {
  return { block, key, src, live: false, width: 80, charset: "unicode", colors: COLORS, as, scale: 1 };
}

test("the last request of a fence drawn, a dropped fence never; text and PNG; the same picture the same PNG", async () => {
  const worker = new Worker(entry("tui-diagram-worker"));
  const answers: DiagramAnswer[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  worker.on("message", (answer: DiagramAnswer) => {
    answers.push(answer);
    for (const waiter of waiters.filter((candidate) => answers.length >= candidate.count)) {
      waiter.resolve();
    }
  });
  const failed = new Promise<never>((_, reject) => worker.on("error", reject));
  const until = (count: number): Promise<void> => Promise.race([failed, new Promise<void>((resolve) => waiters.push({ count, resolve }))]);
  const send = (message: ToDiagrams): void => worker.postMessage(message);
  try {
    // all sent before the engine is loaded: the thread takes none of them until it is
    send({ kind: "draw", request: request("a", "a1", "flowchart LR\n  A --> B", "text") });
    send({ kind: "draw", request: request("a", "a2", "flowchart LR\n  A[Client] --> B[Hub]", "text") });
    send({ kind: "draw", request: request("c", "c1", "flowchart LR\n  C --> D", "text") });
    send({ kind: "drop", block: "c" });
    send({ kind: "draw", request: request("b", "b1", "flowchart LR\n  X --> Y", "png") });
    await until(2);
    assert.deepEqual(
      answers.map((answer) => (answer.kind === "drawn" ? answer.key : answer.kind)),
      ["a2", "b1"],
      "the last of a, then b; never a1, never the dropped c",
    );
    const text = answers[0];
    assert.ok(text?.kind === "drawn" && "rows" in text.result, "text");
    assert.ok(text.result.rows.flat().some((run) => run.text.includes("Client")));
    const image = answers[1];
    assert.ok(image?.kind === "drawn" && "png" in image.result, "a PNG");
    assert.equal(Buffer.from(image.result.png, "base64").subarray(1, 4).toString(), "PNG");
    assert.ok(image.result.width > 0 && image.result.height > 0);

    // asked again (another request of the same picture): the same PNG
    send({ kind: "draw", request: request("b", "b2", "flowchart LR\n  X --> Y", "png") });
    await until(3);
    const again = answers[2];
    assert.ok(again?.kind === "drawn" && again.key === "b2" && "png" in again.result);
    assert.equal(again.result.png, image.result.png);
  } finally {
    await worker.terminate();
  }
});
