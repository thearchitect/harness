// A stdio MCP server standing in for telegram-mcp (no Telegram): `get_me` answers with what its
// environment gave it — the session, the application's keys, the device, the lock — and the program
// that started it, so a test sees the values cage read from the store reach the server, with nothing
// between them. A stand's agents run it through a test manifest's `bin.telegram-mcp`.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

/** The name of the program that started this one: Linux's /proc, macOS's ps. */
function parentName(): string {
  if (process.platform === "linux") {
    return readFileSync(`/proc/${process.ppid}/comm`, "utf8").trim();
  } else {
    return basename(execFileSync("/bin/ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8" }).trim());
  }
}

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
        `parent ${parentName()}`,
      ];
      return { content: [{ type: "text", text: told.join("; ") }] };
    },
  );
  return server;
});
