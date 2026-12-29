// Tools a skill opens. A dangerous tool is reachable only after its skill — the rules of its use — is
// read in the current run: unreachable (`hidden`, the library's way to withdraw a tool) until a
// successful `read` of the skill's SKILL.md whole (no offset, no limit) comes back, then reachable
// with its own exposure until the run's end (magic-context may drop the skill's text from the context
// afterwards). An agent the tools are not for (a subagent) never opens them. One mechanism, two kinds
// of what it gates:
//
// - tools of harness's own (harness's settings): registered hidden, registered again with their own
//   exposure; each call checks it is open too, so a script that kept a tool's reference from an
//   earlier run gets the refusal, not the call;
// - an MCP server's tools (the operator's Telegram): the server registered with every tool hidden
//   (`toolExposure` `*`), registered again with its own configuration — pi restarts its process each
//   time the configuration changes, and the opening read's answer waits until it is connected again
//   (or failed); a subagent's never registers it at all. A closed tool is one
//   no script can call; a call that still comes (a race with the run's end) is blocked with the
//   refusal.
//
// A skill the operator writes himself may be missing: the refusal says so and which skill writes it
// with him, and so does a failed read of the file where it goes — that is where the model looks for it.

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI, McpServerConfig } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { registerOwnTool, type OwnToolDefinition } from "./tool-texts.ts";

/** Tools of harness's own the skill opens. */
export type GatedTools = { kind: "tools"; tools: OwnToolDefinition<TSchema>[] };

/** An MCP server whose tools the skill opens: its configuration now (undefined: not there, as without its secret). */
export type GatedServer = { kind: "server"; name: string; config: () => McpServerConfig | undefined };

export type SkillGate = {
  /** The skill's name: the refusal names it. */
  skill: string;
  /** Its SKILL.md where it is now; undefined: the skill is not there (off, or not written yet). */
  path: () => string | undefined;
  /** A skill the operator writes himself: where it goes, and the skill that writes it with him (the refusal names both while it is missing). */
  missing?: { path: string; writtenBy: string };
  /** Whether this agent may open it at all (never a subagent). */
  allowed: boolean;
  gated: GatedTools | GatedServer;
};

/** The real path of a file, or the path itself where it does not resolve. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Whether a read's arguments take the file whole: no offset and no limit (null is none). */
function whole(input: Record<string, unknown>): boolean {
  return (input.offset === undefined || input.offset === null) && (input.limit === undefined || input.limit === null);
}

/** The prefix of an MCP server's tools' names in pi (`mcp__<server>__<tool>`, the server in pi's letters). */
function serverToolPrefix(name: string): string {
  return `mcp__${name.replace(/[^A-Za-z0-9_]/g, "_")}__`;
}

/** Registers what the skill gates, closed; a whole read of the skill in a run opens it until its end. Answers whether it is open now (tests). */
export function registerSkillGate(pi: ExtensionAPI, gate: SkillGate): () => boolean {
  let open = false;

  /** Why a call of a closed tool is refused. */
  const refusal = (tool: string): string => {
    const opens = `${tool} opens when the ${gate.skill} skill is read whole in this run`;
    if (gate.path() === undefined && gate.missing !== undefined) {
      return `${opens}; there is no ${gate.skill} skill yet (${gate.missing.path}): the ${gate.missing.writtenBy} skill writes it with the operator`;
    } else {
      return opens;
    }
  };

  /** Registers it open or closed; answers whether it is open now. */
  let register: (opened: boolean) => boolean;
  /** Once what an opening registered is there to call (a server: connected again, or failed). */
  let arrival: Promise<void> = Promise.resolve();
  /** Takes what changed outside a run (a server's secret came or went): the server registered closed or taken away. */
  let refresh: () => void;
  const gated = gate.gated;
  switch (gated.kind) {
    case "tools": {
      register = (opened) => {
        for (const tool of gated.tools) {
          const guarded: OwnToolDefinition<TSchema> = {
            ...tool,
            exposure: opened ? tool.exposure : "hidden",
            execute: async (...args) => {
              if (!open) {
                throw new Error(refusal(tool.name));
              } else {
                return tool.execute(...args);
              }
            },
          };
          registerOwnTool(pi, guarded);
        }
        return opened;
      };
      refresh = () => undefined; // its tools are always there
      break;
    }
    case "server": {
      // the configuration registered now, as text (pi compares it so): a change restarts the server
      let registered: string | undefined;
      const registerAs = (config: McpServerConfig | undefined): void => {
        const text = config !== undefined ? JSON.stringify(config) : undefined;
        if (text === registered) {
          // as it is: pi keeps the server running
        } else if (config === undefined) {
          pi.unregisterMcpServer(gated.name);
          registered = undefined;
        } else {
          pi.registerMcpServer(gated.name, config);
          registered = text;
        }
      };
      // the opening's server connected: pi's MCP extension handles a change of the servers before this
      // extension does, each handler awaited (agent/src/runtime.ts puts it first), so a change this
      // extension sees with the server open is one whose connection has settled
      let connected: (() => void) | undefined;
      pi.on("mcp_servers_change", (event) => {
        const server = event.servers.find((candidate) => candidate.name === gated.name);
        if (connected !== undefined && server !== undefined && server.config.toolExposure?.["*"] !== "hidden") {
          connected();
          connected = undefined;
        } else {
          // not the opening's change
        }
      });
      register = (opened) => {
        const config = gate.allowed ? gated.config() : undefined;
        if (opened && config !== undefined) {
          // the read's answer waits for its tools: the restart leaves a moment when a script finds none
          arrival = new Promise((resolve) => {
            connected = resolve;
          });
        } else {
          // closing, or nothing to open: no one waits
        }
        registerAs(config === undefined ? undefined : opened ? config : { ...config, toolExposure: { "*": "hidden" } });
        return opened && config !== undefined;
      };
      refresh = () => {
        if (open) {
          // open in this run: its end closes it
        } else {
          register(false);
        }
      };
      pi.on("tool_call", (event) => {
        if (!open && event.toolName.startsWith(serverToolPrefix(gated.name))) {
          return { block: true, reason: refusal(event.toolName) };
        } else {
          return undefined; // open, or another tool
        }
      });
      break;
    }
    default:
      throw new Error(`unknown kind of a skill's gate: ${JSON.stringify(gated satisfies never)}`);
  }

  const close = (): void => {
    if (open) {
      open = register(false);
    } else {
      refresh();
    }
  };

  open = register(false);
  pi.on("tool_result", async (event, ctx) => {
    const read = event.toolName === "read" && typeof event.input.path === "string" ? real(resolve(ctx.cwd, event.input.path)) : undefined;
    const path = gate.path();
    if (!gate.allowed || read === undefined) {
      return undefined; // not for this agent, or no read
    } else if (event.isError) {
      if (path === undefined && gate.missing !== undefined && read === real(gate.missing.path)) {
        // the model looks for the skill where it goes: it learns why it is not there
        const text = `There is no ${gate.skill} skill yet (${gate.missing.path}): the ${gate.missing.writtenBy} skill writes it with the operator; what it opens stays closed until it is read whole in a run`;
        return { content: [...event.content, { type: "text", text }] };
      } else {
        return undefined; // another file that failed
      }
    } else if (open || path === undefined) {
      return undefined; // open already, or no skill
    } else if (read === real(path) && whole(event.input)) {
      open = register(true);
      await arrival;
      return undefined;
    } else {
      return undefined; // another file, or a part of it
    }
  });
  // a run sees what came meanwhile (Telegram's session after a login): closed until the skill is read
  pi.on("before_agent_start", () => {
    refresh();
    return undefined;
  });
  pi.on("agent_end", () => close());
  pi.on("session_start", () => close());
  return () => open;
}
