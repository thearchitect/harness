// A tool's answer over the limits: kept whole in a file, the model given its start, its end and the
// file; one within them, or a script's nested call, untouched; images stay.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { limitAnswer, registerAnswerLimit, RESULT_LIMIT_BYTES, RESULT_LIMIT_LINES } from "./answer-limit.ts";

const IMAGE = { type: "image" as const, data: "AAAA", mimeType: "image/png" };

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "answer-limit-"));
}

test("an answer within the limits is the model's as it is", () => {
  const dir = scratch();
  try {
    assert.equal(limitAnswer([{ type: "text", text: "x".repeat(RESULT_LIMIT_BYTES) }, IMAGE], "call-1", dir), undefined);
    assert.equal(limitAnswer([{ type: "text", text: Array(RESULT_LIMIT_LINES).fill("line").join("\n") }], "call-2", dir), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("over the bytes, over the lines, one long line: kept whole in a file; the model gets its start, its end and the file; images stay", () => {
  const dir = scratch();
  try {
    const cases = {
      bytes: Array.from({ length: 1500 }, (_, index) => `row ${index} ${"y".repeat(100)}`).join("\n"),
      lines: Array.from({ length: RESULT_LIMIT_LINES + 5 }, (_, index) => `row ${index}`).join("\n"),
      long: `start ${"z".repeat(RESULT_LIMIT_BYTES * 2)} end`,
    };
    for (const [name, text] of Object.entries(cases)) {
      const limited = limitAnswer([{ type: "text", text: text.slice(0, 10) }, { type: "text", text: text.slice(10) }, IMAGE], `call/${name}`, dir);
      assert.ok(limited !== undefined, `${name}: over the limits`);
      const [first, ...rest] = limited;
      assert.deepEqual(rest, [IMAGE], `${name}: the image after the text`);
      const shown = first?.type === "text" ? first.text : "";
      const file = join(dir, `call-${name}.txt`);
      assert.equal(readFileSync(file, "utf8"), `${text.slice(0, 10)}\n${text.slice(10)}`, `${name}: the file holds the answer whole`);
      assert.ok(shown.includes(file), `${name}: the file named`);
      assert.ok(Buffer.byteLength(shown) < 16 * 1024, `${name}: the model's part is small (${Buffer.byteLength(shown)} B)`);
      assert.match(shown, /not shown/, `${name}: what is left out is said`);
    }
    const lines = limitAnswer([{ type: "text", text: cases.lines }], "call-x", dir)?.[0];
    assert.match(lines?.type === "text" ? lines.text : "", new RegExp(`\\nrow 0\\n[\\s\\S]*\\nrow ${RESULT_LIMIT_LINES + 4}$`), "its first and its last lines");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script's call (a nested one) is the script's: untouched", async () => {
  let handler: ((event: unknown, ctx: unknown) => Promise<unknown>) | undefined;
  registerAnswerLimit({ on: (_name: string, given: typeof handler) => (handler = given) } as unknown as ExtensionAPI);
  const answer = await handler?.({ type: "tool_result", toolCallId: "p/1", parentToolCallId: "p", content: [{ type: "text", text: "w".repeat(RESULT_LIMIT_BYTES * 3) }], isError: false }, {});
  assert.equal(answer, undefined);
});
