// No tool's answer floods the model's context. An answer the model reads (its text blocks) longer
// than RESULT_LIMIT_BYTES or RESULT_LIMIT_LINES is kept whole in the session workspace
// (`tool-results/<call>.txt`) and the model gets its start and end, with the file to read the rest
// from. Whatever the tool: a
// list that grew with the session, an MCP server's page, a recovered transcript. What a script gets
// of a call it made (a nested call: `parentToolCallId`) is the script's to cut, and the script's
// own answer is held here as any. The secrets of the answer are masked before (ask_secret.ts,
// registered first); what clients draw (`details`) and what scripts get (`structuredContent`)
// stay as they are.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MAX_LINES, type ExtensionAPI, type ExtensionContext, type ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { Buffer } from "node:buffer";
import { taskSize } from "#protocol/tasks.ts";
import { scratchWorkspaceRoot } from "../core/authorize.ts";

/** The longest answer the model reads whole: both limits hold. */
export const RESULT_LIMIT_BYTES = 100 * 1024;
export const RESULT_LIMIT_LINES = DEFAULT_MAX_LINES;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** The excerpt of a text over the limits: its first and last lines, each part within its bytes (the end matters more: errors, summaries). */
const EXCERPT_HEAD_LINES = 20;
const EXCERPT_TAIL_LINES = 80;
const EXCERPT_HEAD_BYTES = 2560;
const EXCERPT_TAIL_BYTES = 12 * 1024 - EXCERPT_HEAD_BYTES;

/** An answer's text as the model reads it: its text blocks, one after another. */
function answerText(content: readonly Content[]): string {
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** The answer in place of a text over the limits: its size, where it is whole, its start and end. */
export function limitedText(text: string, file: string): string {
  const total = { bytes: Buffer.byteLength(text), lines: text.split("\n").length };
  const head = `an answer of ${total.lines} lines, ${taskSize(total.bytes)}: its start and end below; the whole is ${file} (read it with read or rg)`;
  const lines = text.replace(/\n$/, "").split("\n");
  const headLines = takeLines(lines, EXCERPT_HEAD_LINES, EXCERPT_HEAD_BYTES, "start");
  const tailLines = takeLines(lines.slice(headLines.length), EXCERPT_TAIL_LINES, EXCERPT_TAIL_BYTES, "end");
  // what is not shown: whole lines between the parts, and the rest of a line cut to fit its part
  const hidden = Math.max(0, lines.length - headLines.length - tailLines.length);
  const hiddenBytes = Math.max(0, total.bytes - Buffer.byteLength([...headLines, ...tailLines].join("\n")));
  const gap =
    hidden > 0
      ? `… ${hidden} ${hidden === 1 ? "line" : "lines"} (${taskSize(hiddenBytes)}) not shown — the whole: ${file} …`
      : `… ${taskSize(hiddenBytes)} of a long line not shown — the whole: ${file} …`;
  return `${head}\n\n${[...headLines, gap, ...tailLines].join("\n")}`;
}

/** At most `count` lines within `bytes`, from the start or from the end; a line too long for them is cut with `…`. */
function takeLines(lines: string[], count: number, bytes: number, from: "start" | "end"): string[] {
  const ordered = from === "start" ? lines : [...lines].reverse();
  const taken: string[] = [];
  let used = 0;
  for (const line of ordered) {
    const size = Buffer.byteLength(line) + 1;
    if (taken.length >= count) {
      break;
    } else if (used + size <= bytes) {
      taken.push(line);
      used += size;
    } else if (taken.length === 0) {
      const characters = [...line];
      const kept = from === "start" ? characters.slice(0, bytes - 4) : characters.slice(-(bytes - 4));
      taken.push(from === "start" ? `${kept.join("")}…` : `…${kept.join("")}`); // one line longer than the part: its own piece of it
      break;
    } else {
      break;
    }
  }
  return from === "start" ? taken : taken.reverse();
}

/** Whether a text is over the limits. */
export function overLimit(text: string): boolean {
  return Buffer.byteLength(text) > RESULT_LIMIT_BYTES || text.split("\n").length > RESULT_LIMIT_LINES;
}

/** An answer held to the limits: unchanged (undefined) when within them, else kept whole in `dir` and cut. */
export function limitAnswer(content: readonly Content[], toolCallId: string, dir: string): Content[] | undefined {
  const text = answerText(content);
  if (!overLimit(text)) {
    return undefined;
  } else {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${toolCallId.replaceAll("/", "-")}.txt`);
    writeFileSync(file, text);
    // the images stay, after the text
    return [{ type: "text", text: limitedText(text, file) }, ...content.filter((block) => block.type !== "text")];
  }
}

export function registerAnswerLimit(pi: ExtensionAPI): void {
  pi.on("tool_result", async (event, ctx: ExtensionContext): Promise<ToolResultEventResult | undefined> => {
    if (event.parentToolCallId !== undefined) {
      return undefined; // a script's call: the script decides what of it reaches the model
    } else {
      const limited = limitAnswer(event.content as Content[], event.toolCallId, join(await scratchWorkspaceRoot(ctx), "tool-results"));
      if (limited === undefined) {
        return undefined; // within the limits
      } else {
        // structuredContent is kept: a handler that replaces content alone drops it
        return { content: limited, ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}) };
      }
    }
  });
}
