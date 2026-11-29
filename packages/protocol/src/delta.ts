// A piece of a message being streamed (pi's JSON form of an assistant message event: the delta
// without the accumulated partial message), and how a copy of the message takes it. The agent's
// stream and a `claude` subagent's transcript send the same pieces; every client applies them here.

import { parse as parsePartialJson } from "partial-json";

export type Delta = { type: string; contentIndex?: number; delta?: string; id?: string; toolName?: string };

/** A streamed message as deltas build it: pi's message shape, loosely typed. */
export type StreamedMessage = { role: string; content?: unknown; [key: string]: unknown };

/** A tool call's arguments from the JSON written so far; the last ones that parsed while it cannot be read yet. */
function partialArguments(partialJson: string, before: unknown): unknown {
  try {
    const parsed: unknown = parsePartialJson(partialJson);
    return parsed !== null && typeof parsed === "object" ? parsed : (before ?? {});
  } catch {
    return before ?? {}; // not readable yet (a key half written): the arguments as they were
  }
}

/** Applies one streaming delta to a copy of the streamed assistant message. */
export function applyDelta<M extends StreamedMessage>(message: M, delta: Delta | undefined): M {
  if (delta === undefined || delta.contentIndex === undefined) {
    return message;
  } else {
    const content = [...((message.content as { type: string; [key: string]: unknown }[] | undefined) ?? [])];
    const index = delta.contentIndex;
    const block = content[index];
    switch (delta.type) {
      case "text_start":
        content[index] = { type: "text", text: "" };
        break;
      case "text_delta":
        content[index] = { ...(block ?? { type: "text" }), text: `${String(block?.text ?? "")}${delta.delta ?? ""}` };
        break;
      case "thinking_start":
        content[index] = { type: "thinking", thinking: "" };
        break;
      case "thinking_delta":
        content[index] = { ...(block ?? { type: "thinking" }), thinking: `${String(block?.thinking ?? "")}${delta.delta ?? ""}` };
        break;
      case "toolcall_start":
        content[index] = { type: "toolCall", id: delta.id, name: delta.toolName, arguments: {}, partialJson: "" };
        break;
      case "toolcall_delta": {
        // the arguments so far, as the model writes them (pi-ai reads partial JSON the same way): a call shows them while it is written
        const partialJson = `${String(block?.partialJson ?? "")}${delta.delta ?? ""}`;
        content[index] = { ...(block ?? { type: "toolCall" }), partialJson, arguments: partialArguments(partialJson, block?.arguments) };
        break;
      }
      default:
        break; // ends of blocks: the whole message carries the final form
    }
    return { ...message, content };
  }
}
