// A thinking block with nothing in it yet, as every client shows it. The provider says at once that
// the model began to think, and may hold the text of it until it is done: without a word of its own
// the window would look stuck meanwhile.

import type { Message } from "../model/agent-model.ts";

/** What stands in place of the thinking until its first words. */
export const THINKING = "thinking...";

type Block = { type: string; thinking?: string };

/** The message being written as it is drawn: its last block, a thinking still without text, says so. */
export function drawnLive(message: Message): Message {
  const content = Array.isArray(message.content) ? (message.content as Block[]) : [];
  const last = content.at(-1);
  if (last?.type === "thinking" && (last.thinking ?? "").trim() === "") {
    return { ...message, content: [...content.slice(0, -1), { ...last, thinking: THINKING }] };
  } else {
    return message;
  }
}
