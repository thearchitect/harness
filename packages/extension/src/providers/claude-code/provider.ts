// The claude-code provider: the user's own Claude Code on their Claude subscription as a model of
// pi. Its models are Anthropic's catalog under the provider `claude-code` (the same ids, windows,
// thinking levels and prices: costs show as their API equivalent); a reference such as
// `claude-code/opus:medium` resolves as any. pi's loop, tools, gates, modes and session stay as
// they are: Claude only writes the messages (session.ts). One Claude process per pi session while
// it works (stopped after a few idle minutes, its session resumed by the next request); the branch
// records where Claude stands, so an agent that starts again resumes it.

import type { ExtensionAPI, ExtensionContext, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { Api, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { claudeCommand, resolveCommand } from "../../claude/launch.ts";
import type { SyncPoint } from "./conversation.ts";
import { customData, ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { ClaudeCodeSession, type ClaudeCodeDeps } from "./session.ts";

export const CLAUDE_CODE_PROVIDER = "claude-code";
export const CLAUDE_CODE_API = "claude-code";

/** The custom entry where the branch records where its Claude session stands. */
export const CLAUDE_CODE_ENTRY = ENTRY_TYPES.claudeCode.type;

/** Anthropic's chat models as claude-code's. */
export function claudeCodeModels(): ProviderModelConfig[] {
  return Object.values(ANTHROPIC_MODELS as Record<string, Model<Api>>)
    .filter((model) => model.type === undefined || model.type === "chat")
    .map((model) => ({
      id: model.id,
      name: `${model.name} (Claude Code)`,
      api: CLAUDE_CODE_API,
      input: model.input as ("text" | "image")[],
      cost: model.cost,
      reasoning: model.reasoning,
      ...(model.thinkingLevelMap !== undefined ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    }));
}

export type ClaudeCodeProviderDeps = Omit<ClaudeCodeDeps, "recorded" | "cwd">;

/**
 * Registers the provider when Claude Code is installed (its login is checked at the first request,
 * with the reason when it fails), and follows the session: a new or another session closes the
 * Claude it had, the session's end closes it, each run's end records where Claude stands.
 */
export function registerClaudeCode(pi: ExtensionAPI, deps: ClaudeCodeProviderDeps): void {
  const env = deps.env ?? process.env;
  if (resolveCommand(claudeCommand(env), env.PATH) === undefined) {
    return; // no Claude Code here: no claude-code models
  } else {
    let ctx: ExtensionContext | undefined;
    const sessionDeps: ClaudeCodeDeps = { ...deps, cwd: () => ctx?.cwd ?? process.cwd(), recorded: () => (ctx !== undefined ? recorded(ctx) : undefined) };
    let main = new ClaudeCodeSession(sessionDeps);
    let lastRecorded: string | undefined;

    pi.registerProvider(CLAUDE_CODE_PROVIDER, {
      name: "Claude Code",
      baseUrl: "claude-code:",
      // no key: Claude Code runs on the subscription it is logged in with
      apiKey: "subscription",
      api: CLAUDE_CODE_API,
      models: claudeCodeModels(),
      streamSimple: (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => {
        if (main.busy) {
          // another caller of the model while the session's turn runs: a Claude session of its own
          const ephemeral = new ClaudeCodeSession(sessionDeps, true);
          const stream = ephemeral.stream(model, context, options);
          void stream.result().finally(() => ephemeral.close());
          return stream;
        } else {
          return main.stream(model, context, options);
        }
      },
    });

    pi.on("session_start", async (_event, context) => {
      ctx = context;
      lastRecorded = undefined;
      await main.close();
      main = new ClaudeCodeSession(sessionDeps);
    });
    pi.on("session_shutdown", async () => {
      await main.close();
    });
    pi.on("agent_end", () => {
      const point = main.syncPoint();
      const key = point !== undefined ? JSON.stringify(point) : undefined;
      if (point !== undefined && key !== lastRecorded) {
        lastRecorded = key;
        pi.appendEntry<SyncPoint>(CLAUDE_CODE_ENTRY, writeEntry(ENTRY_TYPES.claudeCode, point));
      } else {
        // Claude was not asked, or stands where it was
      }
    });
  }
}

/** The last point of Claude's session the branch recorded. */
function recorded(ctx: ExtensionContext): SyncPoint | undefined {
  const points = ctx.sessionManager
    .getBranch()
    .map((entry) => customData<SyncPoint>(ENTRY_TYPES.claudeCode, entry))
    .filter((data): data is SyncPoint => data !== undefined);
  return points.at(-1);
}
