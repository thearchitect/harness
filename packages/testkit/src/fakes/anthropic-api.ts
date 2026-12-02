// An emulated Anthropic Messages API for the claude-code provider's tests: the real Claude Code
// runs against it (ANTHROPIC_BASE_URL), never against Anthropic. Each streamed request of the
// conversation plays the next scripted turn nobody played yet (claimed once through a directory
// next to the turns' file, as the scripted model's: several Claude processes share one script) and
// is recorded whole (JSONL), for assertions on what the model was given; a request with the same
// messages again (Claude's own retries of an error, with or without some options) gets the same
// answer. A request without a turn left answers
// "(no scripted Claude turn)", so a test fails visibly.
// https://platform.claude.com/docs/en/api/messages-streaming

import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type ClaudeTurn = {
  thinking?: string;
  text?: string;
  /** harness's tools by their names in pi (the emulator calls them `mcp__harness__<name>`). */
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  /** Answers with this API error instead: its HTTP status, error type and message, a 429's `retry-after`. */
  error?: { status: number; type?: string; message?: string; retryAfterS?: number };
  /** Holds the message after its start until the test opens this gate (`StandHome.open`), or the client hangs up. */
  until?: string;
};

/** What the emulator reads and writes: the turns (JSON array), the requests (JSONL), the gates' directory. */
export type MessagesApiFiles = { turns: string; requests: string; gates: string };

const GATE_POLL_MS = 20;

/** Claims turn `index` for this request; false when another request played it. */
function claim(turns: string, index: number): boolean {
  const dir = `${turns}.played`;
  mkdirSync(dir, { recursive: true });
  try {
    mkdirSync(`${dir}/${index}`);
    return true;
  } catch {
    return false;
  }
}

function nextTurn(turns: string): ClaudeTurn | undefined {
  const list = existsSync(turns) ? (JSON.parse(readFileSync(turns, "utf8")) as ClaudeTurn[]) : [];
  for (let index = 0; index < list.length; index += 1) {
    if (claim(turns, index)) {
      return list[index];
    } else {
      // played by another request
    }
  }
  return undefined;
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

/** Resolves when the gate is open (true) or the client went away (false). */
async function held(gate: string, request: IncomingMessage): Promise<boolean> {
  let gone = false;
  request.socket.once("close", () => (gone = true));
  while (!existsSync(gate) && !gone) {
    await new Promise((resolve) => setTimeout(resolve, GATE_POLL_MS));
  }
  return !gone;
}

/** One scripted turn as the Messages API's stream. */
async function stream(response: ServerResponse, request: IncomingMessage, body: { model?: string }, turn: ClaudeTurn | undefined, files: MessagesApiFiles): Promise<void> {
  const send = (event: string, data: object): void => {
    response.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  };
  const played: ClaudeTurn = turn ?? { text: "(no scripted Claude turn)" };
  const calls = played.toolCalls ?? [];
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  send("message_start", {
    message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 1 } },
  });
  if (played.until !== undefined && !(await held(`${files.gates}/${played.until}`, request))) {
    return; // the client hung up (an interrupt)
  } else {
    let index = 0;
    if (played.thinking !== undefined) {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { index, delta: { type: "thinking_delta", thinking: played.thinking } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: `sig-${randomUUID()}` } });
      send("content_block_stop", { index });
      index += 1;
    } else {
      // no thinking
    }
    if (played.text !== undefined) {
      const half = Math.floor(played.text.length / 2);
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: played.text.slice(0, half) } });
      send("content_block_delta", { index, delta: { type: "text_delta", text: played.text.slice(half) } });
      send("content_block_stop", { index });
      index += 1;
    } else {
      // tool calls only
    }
    for (const call of calls) {
      const input = JSON.stringify(call.args);
      const half = Math.floor(input.length / 2);
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${randomUUID().replaceAll("-", "")}`, name: `mcp__harness__${call.name}`, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: input.slice(0, half) } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: input.slice(half) } });
      send("content_block_stop", { index });
      index += 1;
    }
    send("message_delta", { delta: { stop_reason: calls.length > 0 ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
    send("message_stop", {});
    response.end();
  }
}

/** The last request of this Claude process (its messages) and the turn it got. */
type Last = { messages: string; turn: ClaudeTurn | undefined };

async function handle(request: IncomingMessage, response: ServerResponse, files: MessagesApiFiles, last: { current?: Last }): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  const path = (request.url ?? "").split("?")[0];
  if (request.method === "POST" && path === "/v1/messages/count_tokens") {
    json(response, 200, { input_tokens: 100 });
  } else if (request.method === "POST" && path === "/v1/messages") {
    const body = JSON.parse(text) as { model?: string; stream?: boolean; messages?: unknown };
    appendFileSync(files.requests, `${JSON.stringify(body)}\n`);
    const messages = JSON.stringify(body.messages);
    const turn = last.current?.messages === messages ? last.current.turn : nextTurn(files.turns);
    last.current = { messages, turn };
    if (turn?.error !== undefined) {
      const error = turn.error;
      json(response, error.status, { type: "error", error: { type: error.type ?? "api_error", message: error.message ?? "scripted error" } }, error.retryAfterS !== undefined ? { "retry-after": String(error.retryAfterS) } : {});
    } else if (body.stream === true) {
      await stream(response, request, body, turn, files);
    } else {
      json(response, 400, { type: "error", error: { type: "invalid_request_error", message: "the emulator streams only" } });
    }
  } else {
    json(response, 404, { type: "error", error: { type: "not_found_error", message: `${request.method} ${path}: not emulated` } });
  }
}

/** Serves the emulated API on a free local port: its base URL, and how to stop it. */
export async function serveMessagesApi(files: MessagesApiFiles): Promise<{ url: string; close: () => void }> {
  const last: { current?: Last } = {};
  const server = createServer((request, response) => {
    handle(request, response, files, last).catch((error: unknown) => {
      if (!response.headersSent) {
        json(response, 500, { type: "error", error: { type: "api_error", message: String(error) } });
      } else {
        response.destroy();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}
