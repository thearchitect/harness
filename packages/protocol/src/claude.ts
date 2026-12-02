// The records of Claude Code's headless mode (`claude -p --output-format stream-json
// --include-partial-messages --replay-user-messages`), as far as the claude-code provider reads them:
// the documented shapes of `system` (init, api_retry), the partial messages (`stream_event`: the
// Messages API's stream events), the transcript's entries as they are written (`assistant`, `user`:
// their ids, where a session can be cut back), `result`, and the stream-json input harness writes.
// Unknown message types and fields are ignored by the reader, so newer versions do not break it.
// https://code.claude.com/docs/en/headless, the Agent SDK's SDKMessage and SDKUserMessage

export type ClaudeOutput =
  | { type: "system"; subtype: "init"; session_id: string; model: string; apiKeySource?: string; capabilities?: string[]; claude_code_version?: string; tools?: string[] }
  | { type: "system"; subtype: "api_retry"; attempt: number; max_retries: number; retry_delay_ms: number; error_status?: number; error?: string; session_id: string }
  | { type: "stream_event"; event: ClaudeStreamEvent; parent_tool_use_id: string | null; session_id: string }
  /** An entry of Claude's message (one per content block), as written to its transcript. */
  | { type: "assistant"; uuid: string; message: { id?: string }; parent_tool_use_id: string | null; session_id: string }
  /** A user entry: a tool's result, or (`isReplay`) a message harness wrote, given back with its id. */
  | { type: "user"; uuid?: string; isReplay?: boolean; isSynthetic?: boolean; parent_tool_use_id: string | null; session_id: string }
  | {
      type: "result";
      subtype: string;
      is_error: boolean;
      result?: string;
      errors?: string[];
      num_turns?: number;
      total_cost_usd?: number;
      api_error?: string;
      session_id: string;
    }
  | { type: "control_response"; response: { subtype: "success" | "error"; request_id: string; error?: string } };

/** The Messages API's stream events, as Claude Code passes them on. */
export type ClaudeStreamEvent =
  | { type: "message_start"; message: { id?: string; model?: string; usage?: ClaudeUsage } }
  | { type: "content_block_start"; index: number; content_block: { type: "text" } | { type: "thinking" } | { type: "redacted_thinking"; data?: string } | { type: "tool_use"; id: string; name: string } | { type: string } }
  | { type: "content_block_delta"; index: number; delta: { type: "text_delta"; text: string } | { type: "thinking_delta"; thinking: string } | { type: "signature_delta"; signature: string } | { type: "input_json_delta"; partial_json: string } | { type: string } }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; delta: { stop_reason?: string | null }; usage?: ClaudeUsage }
  | { type: "message_stop" }
  | { type: string };

export type ClaudeUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

export type ClaudeInputContent = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/** What harness writes to Claude's stdin (`--input-format stream-json`). */
export type ClaudeInput =
  /** `client_composed`: delivered as written (no `@path` expansion, no slash commands, none of Claude's attachments with it). */
  | { type: "user"; message: { role: "user"; content: ClaudeInputContent[] }; parent_tool_use_id: null; session_id: string; client_composed: true }
  | { type: "control_request"; request_id: string; request: { subtype: "interrupt" } };

/** A request on the bridge socket between `harness claude-bridge mcp` and the agent. */
export type BridgeRequest = { token: string; kind: "mcp"; message: unknown };
