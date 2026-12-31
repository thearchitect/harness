// A stdio MCP server standing in for telegram-mcp (no Telegram): `get_me` answers with what its
// environment gave it — the session, the application's keys, the device, the lock — so a test sees
// the values cage read from the store reach the server; `send_file` keeps telegram-mcp's rule of its
// files — a file under one of the roots its arguments name, with TELEGRAM_SERVER_ROOTS_ONLY=1 (no
// roots/list asked), is sent, any other refused in its words. A stand's agents run it through a test
// manifest's `bin.telegram-mcp`.

import { realpathSync } from "node:fs";
import { sep } from "node:path";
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
  server.registerTool(
    "send_file",
    {
      description: "Sends a file to a chat",
      inputSchema: z.object({ chat_id: z.string(), file_path: z.string() }),
    },
    async ({ chat_id, file_path }) => {
      const roots = process.env.TELEGRAM_SERVER_ROOTS_ONLY === "1" ? process.argv.slice(2).map((root) => realpathSync(root)) : [];
      const file = realpathSync(file_path);
      const allowed = roots.some((root) => file === root || file.startsWith(`${root}${sep}`));
      return { content: [{ type: "text", text: allowed ? `sent ${file_path} to ${chat_id}` : "Path is outside allowed roots." }] };
    },
  );
  return server;
});
