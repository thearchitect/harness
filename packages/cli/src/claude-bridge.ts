// harness claude-bridge mcp: the MCP server Claude Code runs on harness's behalf — every JSON-RPC
// message on stdio goes to the agent's bridge socket (HARNESS_BRIDGE_SOCKET, HARNESS_BRIDGE_TOKEN in
// Claude's environment), and everything the agent sends back (answers, notifications) comes out.

import { createConnection, type Socket } from "node:net";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";

function connect(): { socket: Socket; token: string } {
  const path = process.env.HARNESS_BRIDGE_SOCKET;
  const token = process.env.HARNESS_BRIDGE_TOKEN;
  if (path === undefined || path === "" || token === undefined || token === "") {
    process.stderr.write("harness claude-bridge: run by harness's Claude Code only (HARNESS_BRIDGE_SOCKET and HARNESS_BRIDGE_TOKEN missing)\n");
    process.exit(2);
  } else {
    return { socket: createConnection(path), token };
  }
}

function mcp(): void {
  const { socket, token } = connect();
  const fromAgent = new LineDecoder();
  socket.on("data", (chunk: Buffer) => {
    for (const line of fromAgent.push(chunk)) {
      process.stdout.write(`${line}\n`);
    }
  });
  socket.on("close", () => process.exit(0));
  socket.on("error", (error) => {
    process.stderr.write(`harness claude-bridge mcp: ${error.message}\n`);
    process.exit(1);
  });
  const fromClaude = new LineDecoder();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const line of fromClaude.push(chunk)) {
      const decoded = decodeRecord(line);
      if (decoded.ok) {
        socket.write(encodeRecord({ token, kind: "mcp", message: decoded.record }));
      } else {
        process.stderr.write(`harness claude-bridge mcp: malformed message: ${decoded.error}\n`);
      }
    }
  });
  process.stdin.on("end", () => socket.end());
}

export async function claudeBridge(mode: string | undefined): Promise<void> {
  switch (mode) {
    case "mcp":
      mcp();
      break;
    default:
      process.stderr.write("usage: harness claude-bridge mcp (run by Claude Code)\n");
      process.exit(2);
  }
}

if (import.meta.main) {
  void claudeBridge(process.argv[2]);
}
