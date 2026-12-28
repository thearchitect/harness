/**
 * harness - the `browser` MCP server (stdio): a session's side of the machine's browser. It holds
 * no browser: every call goes to the hub of its machine (its unix socket, HARNESS_HOME) as
 * `browser_call`, for HARNESS_CALLER — the agent it works for — and the hub's browser host runs it
 * (extension/browser/host.ts). The extension's deps.ts registers it with codemode exposure; a machine lends it to another hub's
 * sessions as `browser-on-<machine>` (the hub starts it there with the caller of that session).
 *
 * Tools:
 * - run: Playwright code on a tab of the machine's browser, or on a session's own profile;
 * - show: a tab brought to the operator (a session's profile reopened in a window);
 * - tabs: the browser's tabs, whose each is.
 * Their texts are the session's instruction set's (`mcp_tools.browser`), given in BROWSER_TEXTS_ENV.
 */

import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { HubConnection } from "#client/connection.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { unixTransport } from "#hub/endpoints/transports.ts";
import type { McpToolTexts } from "#extension/core/instruction-sets.ts";
import type { BrowserCallArgs, BrowserContent } from "#protocol/hub.ts";
import { SECRET_VALUES_META, SECRETS_TAKEN_META } from "#protocol/browser-secrets.ts";
import { BROWSER_TEXTS_ENV } from "#protocol/browsers.ts";
import { machineIdentity } from "#hub/machine.ts";

/** The tools and their parameters this server has: each needs its text from the set. */
const TOOLS = { run: ["profile", "tab", "url", "secrets", "script"], show: ["profile", "tab", "url"], tabs: [] } as const;

type Texts = { [Tool in keyof typeof TOOLS]: { description: string; parameters: Record<(typeof TOOLS)[Tool][number], string> } };

/** The texts from the environment, every tool's and parameter's there; else what is missing. */
function readTexts(encoded: string | undefined): Texts | string {
  let given: McpToolTexts;
  try {
    given = JSON.parse(Buffer.from(encoded ?? "", "base64").toString("utf8")) as McpToolTexts;
  } catch {
    return `${BROWSER_TEXTS_ENV} holds no JSON in base64`;
  }
  const missing = Object.entries(TOOLS).flatMap(([tool, parameters]) =>
    given[tool] === undefined ? [tool] : parameters.filter((parameter) => given[tool]?.parameters?.[parameter] === undefined).map((parameter) => `${tool}.${parameter}`),
  );
  if (missing.length > 0) {
    return `${BROWSER_TEXTS_ENV} lacks the texts of ${missing.join(", ")}`;
  } else {
    return given as Texts;
  }
}

function failure(error: unknown): CallToolResult {
  return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
}

/** The hub of this machine, connected once and again after it closed. */
function hubOf(home: string): () => Promise<HubConnection> {
  let connection: Promise<HubConnection> | undefined;
  return () => {
    if (connection === undefined) {
      const opening = unixTransport(socketPath(home)).then((transport) => HubConnection.open(transport, { client: "mcp:browser", machine: machineIdentity() }));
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

function serve(hub: () => Promise<HubConnection>, caller: string, texts: Texts): void {
  // the secrets' values a lent browser's call brings in its `_meta`, and what its script took back the
  // same way (protocol/browser-secrets.ts); a call of this machine's own agent brings none: its hub asks the agent
  const call = async (args: Omit<BrowserCallArgs, "caller">, meta?: Record<string, unknown>): Promise<CallToolResult> => {
    try {
      const brought = meta?.[SECRET_VALUES_META] as Record<string, string> | undefined;
      const { content, secretsTaken } = await (await hub()).request("browser_call", { caller, ...args, ...(brought !== undefined ? { secretValues: brought } : {}) });
      return { content: content.map((part: BrowserContent) => part), ...(secretsTaken !== undefined ? { _meta: { [SECRETS_TAKEN_META]: secretsTaken } } : {}) };
    } catch (error) {
      return failure(error);
    }
  };

  serveStdio(() => {
    const server = new McpServer({ name: "browser", version: "2.0.0" }, { capabilities: { tools: {} } });

    server.registerTool(
      "run",
      {
        description: texts.run.description,
        inputSchema: z.object({
          profile: z.string().optional().describe(texts.run.parameters.profile),
          tab: z.string().optional().describe(texts.run.parameters.tab),
          url: z.string().optional().describe(texts.run.parameters.url),
          secrets: z.array(z.string()).optional().describe(texts.run.parameters.secrets),
          script: z.string().describe(texts.run.parameters.script),
        }),
      },
      async ({ profile, tab, url, script, secrets }, extra) =>
        call(
          { op: "run", script, ...(profile !== undefined ? { profile } : {}), ...(tab !== undefined ? { tab } : {}), ...(url !== undefined ? { url } : {}), ...(secrets !== undefined && secrets.length > 0 ? { secrets } : {}) },
          extra.mcpReq._meta as Record<string, unknown> | undefined,
        ),
    );

    server.registerTool(
      "show",
      {
        description: texts.show.description,
        inputSchema: z.object({
          profile: z.string().optional().describe(texts.show.parameters.profile),
          tab: z.string().optional().describe(texts.show.parameters.tab),
          url: z.string().optional().describe(texts.show.parameters.url),
        }),
      },
      async ({ profile, tab, url }) => call({ op: "show", ...(profile !== undefined ? { profile } : {}), ...(tab !== undefined ? { tab } : {}), ...(url !== undefined ? { url } : {}) }),
    );

    server.registerTool(
      "tabs",
      { description: texts.tabs.description, inputSchema: z.object({}) },
      async () => call({ op: "tabs" }),
    );

    return server;
  });
}

const home = process.env.HARNESS_HOME;
const caller = process.env.HARNESS_CALLER;
const texts = readTexts(process.env[BROWSER_TEXTS_ENV]);
if (home === undefined || home === "" || caller === undefined || caller === "") {
  console.error("[browser] HARNESS_HOME and HARNESS_CALLER name the hub and the agent this server works for: the agent's environment has them");
  process.exit(1);
} else if (typeof texts === "string") {
  console.error(`[browser] its tools' texts come from the session's instruction set (deps.ts): ${texts}`);
  process.exit(1);
} else {
  const hub = hubOf(home);
  process.stdin.on("close", () => process.exit(0));
  serve(hub, caller, texts);
}
