/**
 * harness - the `browser` MCP server (stdio): a session's side of the machine's browsers. It holds
 * no browser: every call goes to the hub of its machine (its unix socket, HARNESS_HOME) as
 * `browser_call`, for HARNESS_CALLER — the agent it works for — and the hub's browser host runs it
 * (extension/browser/host.ts). The extension's deps.ts registers it with codemode exposure; a machine lends it to another hub's
 * sessions as `browser-on-<machine>` (the hub starts it there with the caller of that session).
 *
 * Tools:
 * - list: the machine's browsers;
 * - run: Playwright code on a tab of a browser of the machine, or on a session's own profile;
 * - show: a tab brought to the operator (a session's profile reopened in a window);
 * - tabs: a browser's tabs, whose each is.
 */

import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { HubConnection } from "#client/connection.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import type { BrowserCallArgs, BrowserContent } from "#protocol/hub.ts";

const BROWSER = z
  .string()
  .optional()
  .describe("A browser of the machine by its name (default: default). The operator makes browsers: ask them for one you need.");
const PROFILE = z
  .string()
  .optional()
  .describe("Instead of a browser: a profile of the session's own, <session workspace>/browser/<site> (headless; on the session's machine only)");
const TAB = z.string().optional().describe("Your own tab (default), active (the operator's tab in sight: only when the operator points at it), or a tab's id from tabs");

const RULES = [
  "Only when the operator asks you to work in a browser; never on your own initiative (the browser skill says how).",
  "Work in your own tab. The operator's tabs you see in tabs; read or act in one only when the operator points at it, and never navigate or close it unasked.",
  "A browser-on-<machine> server is a browser of the operator's machine: the operator works there, prefer it.",
].join(" ");

function failure(error: unknown): CallToolResult {
  return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
}

/** The hub of this machine, connected once and again after it closed. */
function hubOf(home: string): () => Promise<HubConnection> {
  let connection: Promise<HubConnection> | undefined;
  return () => {
    if (connection === undefined) {
      const opening = unixTransport(socketPath(home)).then((transport) => HubConnection.open(transport, "mcp:browser"));
      connection = opening;
      opening.then(
        (open) => open.onClose(() => (connection = connection === opening ? undefined : connection)),
        () => (connection = connection === opening ? undefined : connection),
      );
      return opening;
    } else {
      return connection;
    }
  };
}

function serve(hub: () => Promise<HubConnection>, caller: string): void {
  const call = async (args: Omit<BrowserCallArgs, "caller">): Promise<CallToolResult> => {
    try {
      const { content } = await (await hub()).request("browser_call", { caller, ...args });
      return { content: content.map((part: BrowserContent) => part) };
    } catch (error) {
      return failure(error);
    }
  };

  serveStdio(() => {
    const server = new McpServer({ name: "browser", version: "2.0.0" }, { capabilities: { tools: {} } });

    server.registerTool(
      "list",
      { description: "The browsers of this machine: their names, which are open. `default` is always there.", inputSchema: z.object({}) },
      async (): Promise<CallToolResult> => {
        try {
          const { browsers } = await (await hub()).request("browser_list", {});
          return { content: [{ type: "text", text: browsers.map((browser) => `${browser.name}${browser.open ? " (open)" : ""}`).join("\n") }] };
        } catch (error) {
          return failure(error);
        }
      },
    );

    server.registerTool(
      "run",
      {
        description: [
          "Run Playwright code (Patchright: no automation marks) on a tab of a browser of this machine, or on a session's own profile.",
          "`script` is the body of an async function with `page` and `context` in scope; its return value comes back:",
          "a string as text, a screenshot (`return await page.screenshot()`) as an image, anything else as JSON.",
          "The page stays open between calls; `url` navigates first. A dialog of your tab is dismissed and told with the result.",
          RULES,
        ].join(" "),
        inputSchema: z.object({
          browser: BROWSER,
          profile: PROFILE,
          tab: TAB,
          url: z.string().optional().describe("Navigate here before the script runs"),
          script: z
            .string()
            .describe('Async function body, e.g. `await page.getByRole("link", { name: "Docs" }).click(); return await page.locator("body").ariaSnapshot();`'),
        }),
      },
      async ({ browser, profile, tab, url, script }) => call({ op: "run", script, ...(browser !== undefined ? { browser } : {}), ...(profile !== undefined ? { profile } : {}), ...(tab !== undefined ? { tab } : {}), ...(url !== undefined ? { url } : {}) }),
    );

    server.registerTool(
      "show",
      {
        description: [
          "Bring a tab to the operator's front (default: your own) and return its page - URL, title and outline; a tab Memory Saver discarded loads again.",
          "With `profile`: reopens the session's own profile in a visible window (in-page state resets; fails where no window can be shown).",
          RULES,
        ].join(" "),
        inputSchema: z.object({ browser: BROWSER, profile: PROFILE, tab: TAB, url: z.string().optional().describe("Open this page first") }),
      },
      async ({ browser, profile, tab, url }) => call({ op: "show", ...(browser !== undefined ? { browser } : {}), ...(profile !== undefined ? { profile } : {}), ...(tab !== undefined ? { tab } : {}), ...(url !== undefined ? { url } : {}) }),
    );

    server.registerTool(
      "tabs",
      { description: `The tabs of a browser of this machine, from its own list (attached to none): id, whose (operator, yours, another session's), whether you are attached to it, title and address; a tab Memory Saver discarded keeps its id and loads again when a call names it. ${RULES}`, inputSchema: z.object({ browser: BROWSER }) },
      async ({ browser }) => call({ op: "tabs", ...(browser !== undefined ? { browser } : {}) }),
    );

    return server;
  });
}

const home = process.env.HARNESS_HOME;
const caller = process.env.HARNESS_CALLER;
if (home === undefined || home === "" || caller === undefined || caller === "") {
  console.error("[browser] HARNESS_HOME and HARNESS_CALLER name the hub and the agent this server works for: the agent's environment has them");
  process.exit(1);
} else {
  const hub = hubOf(home);
  process.stdin.on("close", () => process.exit(0));
  serve(hub, caller);
}
