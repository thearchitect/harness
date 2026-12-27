// Tools a skill opens. A dangerous tool is reachable only after its skill — the rules of its use — is
// read in the current run: registered unreachable (`hidden`, the library's way to withdraw a tool),
// it is registered again with its own exposure once a successful `read` of the skill's SKILL.md
// whole (no offset, no limit) comes back, and withdrawn again at the run's end (magic-context may
// drop the skill's text from the context afterwards). An agent the tools are not for (a subagent)
// never opens them. Each call checks it is open too: a script that kept a tool's reference from an
// earlier run gets the refusal, not the call.

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { registerOwnTool, type OwnToolDefinition } from "./tool-texts.ts";

export type SkillTools = {
  /** The skill's name: the refusal names it. */
  skill: string;
  /** Its SKILL.md as the session's skills list gives it; undefined: the skill is not laid out (off). */
  path: () => string | undefined;
  /** Whether this agent may open them at all (not a subagent). */
  allowed: boolean;
  tools: OwnToolDefinition<TSchema>[];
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

/** Registers the tools closed; a whole read of the skill in a run opens them until its end. Answers whether they are open now (tests). */
export function registerSkillTools(pi: ExtensionAPI, spec: SkillTools): () => boolean {
  let open = false;

  const register = (opened: boolean): void => {
    for (const tool of spec.tools) {
      const guarded: OwnToolDefinition<TSchema> = {
        ...tool,
        exposure: opened ? tool.exposure : "hidden",
        execute: async (...args) => {
          if (!open) {
            throw new Error(`${tool.name} opens when the ${spec.skill} skill is read whole in this run`);
          } else {
            return tool.execute(...args);
          }
        },
      };
      registerOwnTool(pi, guarded);
    }
    open = opened;
  };

  const close = (): void => {
    if (open) {
      register(false);
    } else {
      // closed already
    }
  };

  register(false);
  pi.on("tool_result", (event, ctx) => {
    const path = spec.path();
    const read = event.toolName === "read" && !event.isError && typeof event.input.path === "string" ? real(resolve(ctx.cwd, event.input.path)) : undefined;
    if (!spec.allowed || open || path === undefined || read === undefined) {
      return undefined; // not for this agent, open already, no skill, or no read
    } else if (read === real(path) && whole(event.input)) {
      register(true);
      return undefined;
    } else {
      return undefined; // another file, or a part of it
    }
  });
  pi.on("agent_end", () => close());
  pi.on("session_start", () => close());
  return () => open;
}
