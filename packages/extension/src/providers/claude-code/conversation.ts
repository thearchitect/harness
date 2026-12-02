// The conversation as the claude-code provider sees it: what it hands to request hooks (the payload:
// system prompt, tools, messages — the conversation a Messages API request would carry), what
// tells it that a context continues the one Claude has (each message's fingerprint), and how a
// context Claude does not have is given to a Claude session (its history as text, its images as
// images, then the new input). Claude Code takes only user messages on its input: a history it does
// not have cannot reach it as messages.

import { createHash } from "node:crypto";
import type { ImageContent, Message, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ClaudeInputContent } from "#protocol/claude.ts";

/**
 * What Claude reads after the session's system prompt: the prompt names the tools as harness
 * declares them, Claude calls them through the bridge.
 */
export const TOOL_NAMES_NOTE = "The tools this prompt names (`read`, `bash`, …) are yours as `mcp__harness__<name>`: call each by that name.";

/** The system prompt Claude runs with: the session's, then the note on its tools' names. */
export function claudeSystemPrompt(system: string): string {
  return `${system}\n\n${TOOL_NAMES_NOTE}`;
}

/** What request hooks see and may replace (magic-context reads the conversation in it). */
export type ClaudeCodePayload = { model: string; system: string; tools: Tool[]; messages: Message[] };

/** Where a session of Claude stands: the session, how many messages of the branch it has, their digest. */
export type SyncPoint = { session: string; count: number; digest: string };

function hash(text: string): string {
  return createHash("sha256").update(text).digest("base64url").slice(0, 32);
}

function contentForm(content: string | (TextContent | ImageContent)[]): unknown {
  return typeof content === "string" ? content : content.map((block) => (block.type === "text" ? ["t", block.text] : ["i", block.mimeType, hash(block.data)]));
}

/** What a message says to the model, without what changes with storing it (timestamps, usage, durations). */
export function fingerprint(message: Message): string {
  switch (message.role) {
    case "user":
      return hash(JSON.stringify(["u", contentForm(message.content)]));
    case "assistant":
      return hash(
        JSON.stringify([
          "a",
          message.content.map((block) => (block.type === "text" ? ["t", block.text] : block.type === "thinking" ? ["k", block.thinking] : ["c", block.id, block.name, block.arguments])),
        ]),
      );
    case "toolResult":
      return hash(JSON.stringify(["r", message.toolCallId, message.isError, contentForm(message.content)]));
    case "system":
      return hash(JSON.stringify(["s", message.content]));
    default:
      throw new Error(`unknown message role: ${JSON.stringify(message satisfies never)}`);
  }
}

export function digest(fingerprints: readonly string[]): string {
  return hash(fingerprints.join(","));
}

/** A message's content as Claude's input blocks (images as images). */
export function inputContent(content: string | (TextContent | ImageContent)[]): ClaudeInputContent[] {
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : content.map((block): ClaudeInputContent => (block.type === "text" ? { type: "text", text: block.text } : { type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } }));
}

function textOf(content: string | (TextContent | ImageContent)[]): string {
  return typeof content === "string" ? content : content.map((block) => (block.type === "text" ? block.text : `[image ${block.mimeType}: after this message]`)).join("\n");
}

/** A message's images, as Claude's input blocks. */
function imagesOf(message: Message): ClaudeInputContent[] {
  const content = message.role === "user" || message.role === "toolResult" ? message.content : [];
  return typeof content === "string" ? [] : inputContent(content.filter((block) => block.type === "image"));
}

/** A message as text; an assistant's thinking stays out (it was the other model's, or signed for another request). */
function render(message: Message): string {
  switch (message.role) {
    case "user":
      return `<user>\n${textOf(message.content)}\n</user>`;
    case "assistant":
      return `<assistant>\n${message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : block.type === "thinking" ? [] : [`<tool_call id="${block.id}" name="${block.name}">${JSON.stringify(block.arguments)}</tool_call>`]))
        .join("\n")}\n</assistant>`;
    case "toolResult":
      return `<tool_result id="${message.toolCallId}" name="${message.toolName}"${message.isError ? ' error="true"' : ""}>\n${textOf(message.content)}\n</tool_result>`;
    case "system":
      return `<system>\n${typeof message.content === "string" ? message.content : message.content.map((block) => block.text).join("\n")}\n</system>`;
    default:
      throw new Error(`unknown message role: ${JSON.stringify(message satisfies never)}`);
  }
}

/**
 * Messages Claude does not have, as one message of a Claude session: the history as text (its tool
 * calls and results written out, each message's images right after it), then the trailing user
 * messages as they are; messages that end in tool results ask to continue from there.
 */
export function reseedInput(messages: readonly Message[]): ClaudeInputContent[] {
  let split = messages.length;
  while (split > 0 && messages[split - 1]?.role === "user") {
    split -= 1;
  }
  const history = messages.slice(0, split);
  const input = messages.slice(split).flatMap((message) => (message.role === "user" ? inputContent(message.content) : []));
  if (history.length === 0) {
    return input;
  } else {
    const blocks: ClaudeInputContent[] = [];
    let text = "<conversation_history>\nThe conversation so far (its tool calls and results written out as text, its images after the message that has them):";
    for (const message of history) {
      text = `${text}\n\n${render(message)}`;
      const images = imagesOf(message);
      if (images.length > 0) {
        blocks.push({ type: "text", text }, ...images);
        text = "";
      } else {
        // text goes on
      }
    }
    blocks.push({ type: "text", text: `${text}\n</conversation_history>` });
    return input.length > 0 ? [...blocks, ...input] : [...blocks, { type: "text", text: "Continue from where the conversation stops." }];
  }
}

/** A tool result as MCP content: text and images. */
export function mcpContent(result: ToolResultMessage): ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] {
  const content = result.content.map((block) => (block.type === "text" ? { type: "text" as const, text: block.text } : { type: "image" as const, data: block.data, mimeType: block.mimeType }));
  return content.length > 0 ? content : [{ type: "text", text: "" }];
}
