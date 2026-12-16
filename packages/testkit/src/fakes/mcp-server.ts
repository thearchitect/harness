// A stdio MCP server for tests (`probe`): `echo` answers `echo: <text>`; `wait` writes
// `<file>.waiting` when its call comes, answers once the test writes its file, and writes
// `<file>.cancelled` when its call is cancelled (the client's notifications/cancelled) instead. Stands configure it in the agents' mcp.json to check what MCP
// integrations reach the models.

import { existsSync, watch, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";

export const MCP_PROBE_SERVER = "probe";

serveStdio(() => {
  const server = new McpServer({ name: MCP_PROBE_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  server.registerTool(
    "echo",
    {
      description: "Answers with the text it got",
      inputSchema: z.object({ text: z.string().describe("What to echo") }),
    },
    async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }),
  );
  server.registerTool(
    "wait",
    {
      description: "Answers once its file is there",
      inputSchema: z.object({ file: z.string().describe("The file it waits for") }),
    },
    async ({ file }, ctx) =>
      await new Promise((resolve) => {
        const watcher = watch(dirname(file), (_, name) => (name === basename(file) ? there() : undefined));
        const there = (): void => {
          if (existsSync(file)) {
            watcher.close();
            resolve({ content: [{ type: "text", text: `waited: ${file}` }] });
          } else {
            // not yet
          }
        };
        ctx.mcpReq.signal.addEventListener("abort", () => {
          watcher.close();
          writeFileSync(`${file}.cancelled`, "");
          resolve({ content: [{ type: "text", text: "cancelled" }], isError: true });
        });
        writeFileSync(`${file}.waiting`, "");
        there();
      }),
  );
  return server;
});
