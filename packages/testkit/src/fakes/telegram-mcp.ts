// A stdio MCP server standing in for telegram-mcp (no Telegram): `get_me` answers with what its
// environment gave it — the session, the application's keys, the device, the lock — so a test
// sees the values `harness secret run` read from the store reach the server. A stand's agents run it
// through a test manifest's `bin.telegram-mcp`.

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

serveStdio(() => {
  const server = new McpServer({ name: "telegram", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.registerTool(
    "get_me",
    {
      description: "The account this session is of",
      inputSchema: z.object({}),
    },
    async () => {
      const env = process.env;
      const told = [
        `session ${env.TELEGRAM_SESSION_STRING ?? "-"}`,
        `app ${env.TELEGRAM_API_ID ?? "-"}/${env.TELEGRAM_API_HASH ?? "-"}`,
        `device ${env.TELEGRAM_DEVICE_MODEL ?? "-"}`,
        `lock ${env.TELEGRAM_SESSION_LOCK ?? "-"}`,
      ];
      return { content: [{ type: "text", text: told.join("; ") }] };
    },
  );
  return server;
});
