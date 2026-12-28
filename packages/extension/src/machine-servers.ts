// The MCP servers of this machine its windows may lend other hubs' sessions (docs/architecture.md):
// the bundle's (deps.ts) and the user's global mcp.json's, an entry of the file taking the place of
// a bundled server of its name, as in pi. Whether each can be lent is the machine's to say: `lend:
// false`; a server reached by its URL (another hub reaches it itself, not through a window); one
// turned off here (`enabled: false`). The launcher (mcp-launch.ts) lists them for the hub and runs
// one for a channel: its command and its environment's values as pi reads them (`${NAME}`, `$NAME`,
// a whole value `!command`, `~/`), through pi's own resolution — its file imported by its path, as
// pi's package exports it not.

import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { McpLend, McpServerListing } from "#protocol/hub.ts";
import { resolveConfigValueOrThrow } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/resolve-config-value.js";
import type { HarnessMcpServerConfig } from "./deps.ts";

/** A server of this machine: its configuration, and whether it can be lent. */
export type MachineServer = { name: string; config: HarnessMcpServerConfig; lend: McpLend };

/** The servers of the user's mcp.json (none when it is not there); an entry neither stdio nor HTTP is pi's to report, not lent. */
function userServers(agentDir: string): Record<string, HarnessMcpServerConfig> {
  const path = join(agentDir, "mcp.json");
  if (!existsSync(path)) {
    return {};
  } else {
    const file = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, unknown> };
    return Object.fromEntries(
      Object.entries(file.mcpServers ?? {}).flatMap(([name, entry]) =>
        typeof entry === "object" && entry !== null && (typeof (entry as { command?: unknown }).command === "string" || typeof (entry as { url?: unknown }).url === "string") ? [[name, entry as HarnessMcpServerConfig]] : [],
      ),
    );
  }
}

/** Whether a server can be lent, as its configuration says. */
function lendOf(config: HarnessMcpServerConfig): McpLend {
  if (config.lend === false) {
    return "never";
  } else if ("url" in config && config.url !== undefined) {
    return "address";
  } else if (config.enabled === false) {
    return "off";
  } else {
    return "yes";
  }
}

/** The bundle's servers, then the user's: an entry of mcp.json in the place of a bundled server of its name. */
export function machineServers(bundled: Record<string, HarnessMcpServerConfig>, agentDir: string): MachineServer[] {
  const user = userServers(agentDir);
  const servers = { ...bundled, ...user };
  return Object.entries(servers).map(([name, config]) => ({ name, config, lend: lendOf(config) }));
}

/** The list the hub keeps and tells its clients (HubStatus.mcpServers). */
export function listing(servers: readonly MachineServer[]): McpServerListing[] {
  return servers.map((server) => ({ name: server.name, description: server.config.description ?? server.name, lend: server.lend }));
}

/** `~` and `~/…` name the home directory, as pi reads a server's command, arguments and folder. */
function expandHome(value: string): string {
  if (value === "~") {
    return homedir();
  } else if (value.startsWith("~/")) {
    return join(homedir(), value.slice(2));
  } else {
    return value;
  }
}

/** How a stdio server runs here: its command, arguments, folder (the home's: no session here) and environment's values resolved. */
export function launchOf(name: string, config: McpServerConfig, env: Record<string, string>): { command: string; args: string[]; cwd: string; env: Record<string, string> } | undefined {
  if (!("command" in config) || config.command === undefined) {
    return undefined;
  } else {
    return {
      command: expandHome(config.command),
      args: (config.args ?? []).map(expandHome),
      cwd: resolve(homedir(), expandHome(config.cwd ?? ".")),
      env: Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, resolveConfigValueOrThrow(value, `MCP server "${name}" env "${key}"`, env)])),
    };
  }
}
