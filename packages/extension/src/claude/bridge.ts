// The bridge between a Claude Code process and this agent: a unix socket in ~/.harness/run
// (directory 0700) with a one-time token. `harness claude-bridge mcp` relays Claude's MCP messages,
// answered here with harness's tools; a change of the tools reaches Claude as
// `notifications/tools/list_changed`.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { BridgeRequest } from "#protocol/claude.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";

/** A tool in tools/list; `_meta`: Claude Code's annotations (alwaysLoad, maxResultSizeChars). */
export type McpTool = { name: string; description: string; inputSchema: unknown; _meta?: Record<string, unknown> };

/** A block of an MCP tool's result. */
export type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export type ToolOutcome = { content: McpContent[]; isError: boolean };

export type BridgeHandlers = {
  tools(): McpTool[];
  /** A call of a tool; `toolUseId`: the id of Claude's tool_use block (its `_meta`). */
  callTool(name: string, args: Record<string, unknown>, toolUseId: string | undefined): Promise<ToolOutcome>;
};

type JsonRpc = { jsonrpc: "2.0"; id?: string | number; method?: string; params?: Record<string, unknown> };

export class Bridge {
  readonly socket: string;
  readonly token = randomBytes(24).toString("hex");
  private readonly server: Server;
  private readonly handlers: BridgeHandlers;
  /** The relays of Claude's MCP client: notifications go to them. */
  private readonly connections = new Set<Socket>();

  private constructor(socket: string, server: Server, handlers: BridgeHandlers) {
    this.socket = socket;
    this.server = server;
    this.handlers = handlers;
  }

  /** `dir`: where its socket goes (~/.harness/run, the user's alone). */
  static async open(dir: string, handlers: BridgeHandlers): Promise<Bridge> {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const socket = join(dir, `claude-${randomUUID().slice(0, 8)}.sock`);
    let bridge: Bridge | undefined;
    const server = createServer((connection) => {
      const decoder = new LineDecoder();
      connection.on("data", (chunk: Buffer) => {
        for (const line of decoder.push(chunk)) {
          const decoded = decodeRecord(line);
          void (async (): Promise<unknown> => {
            if (!decoded.ok) {
              return { error: decoded.error };
            } else if (bridge === undefined) {
              return { error: "the bridge is starting" };
            } else {
              return bridge.answer(decoded.record as BridgeRequest, connection);
            }
          })()
            .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
            .then((reply) => {
              if (reply !== undefined && !connection.destroyed) {
                connection.write(encodeRecord(reply as object));
              } else {
                // a notification (no answer), or the relay is gone
              }
            });
        }
      });
      connection.on("close", () => bridge?.connections.delete(connection));
      connection.on("error", () => undefined);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => resolve());
    });
    bridge = new Bridge(socket, server, handlers);
    return bridge;
  }

  /** One request; undefined for MCP notifications (no answer). */
  private async answer(request: BridgeRequest, connection: Socket): Promise<unknown> {
    if (request.token !== this.token) {
      return { error: "unauthorized" };
    } else {
      this.connections.add(connection);
      return this.mcp(request.message as JsonRpc);
    }
  }

  private async mcp(message: JsonRpc): Promise<unknown> {
    const reply = (result: unknown): unknown => ({ jsonrpc: "2.0", id: message.id, result });
    if (message.id === undefined) {
      return undefined; // notifications/initialized, notifications/cancelled and others
    } else {
      switch (message.method) {
        case "initialize":
          return reply({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "harness", version: "1" } });
        case "ping":
          return reply({});
        case "tools/list":
          return reply({ tools: this.handlers.tools() });
        case "tools/call": {
          const params = message.params ?? {};
          const meta = (params._meta ?? {}) as Record<string, unknown>;
          const toolUseId = typeof meta["claudecode/toolUseId"] === "string" ? meta["claudecode/toolUseId"] : undefined;
          const outcome = await this.handlers.callTool(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>, toolUseId);
          return reply({ content: outcome.content, isError: outcome.isError });
        }
        default:
          return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } };
      }
    }
  }

  /** The tools changed: Claude asks for the list again before its next request. */
  toolsChanged(): void {
    for (const connection of this.connections) {
      connection.write(encodeRecord({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
    }
  }

  close(): void {
    for (const connection of this.connections) {
      connection.destroy();
    }
    this.server.close();
    rmSync(this.socket, { force: true });
  }
}
