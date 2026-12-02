// pi's write, edit and bash, re-registered as sequential (a batch holding one of them runs in
// order, so a dependent call sees the previous call's effect). bash additionally gets a per-call
// interrupt for "/-", the session's shell settings and the session's secrets in its environment;
// a bash call that ran long says so in its result: such commands are background tasks.

import {
  createBashToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  SettingsManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { interruptedError, type Interrupts } from "../core/interrupts.ts";
import { sessionSecrets } from "./secrets.ts";

/** A bash call longer than this is told that it should have been a background task. */
export const LONG_BASH_MS = 60_000;

/** The note a long bash call's result ends with. */
export function longBashNote(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const took = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  return `[this command took ${took}: run commands that take this long with task_start, not bash]`;
}

/** `agentDir`: pi's agent directory (its settings name the shell and its prefix). */
export function registerBuiltins(pi: ExtensionAPI, interrupts: Interrupts, agentDir: string): void {
  pi.registerTool({ ...createWriteToolDefinition(process.cwd()), executionMode: "sequential" });
  pi.registerTool({ ...createEditToolDefinition(process.cwd()), executionMode: "sequential" });

  const bashTool = createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...bashTool,
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate, ctx) => {
      const interrupt = interrupts.register(toolCallId, "work");
      const started = Date.now();
      try {
        // every project is trusted: its shell settings count
        const settings = SettingsManager.create(ctx.cwd, agentDir, { projectTrusted: true });
        const secrets = sessionSecrets.env(ctx.sessionManager.getSessionId());
        const sessionBashTool = createBashToolDefinition(ctx.cwd, {
          commandPrefix: settings.getShellCommandPrefix(),
          shellPath: settings.getShellPath(),
          spawnHook: (spawn) => ({ ...spawn, env: { ...spawn.env, ...secrets } }),
        });
        const result = await sessionBashTool.execute(
          toolCallId,
          params,
          signal !== undefined ? AbortSignal.any([signal, interrupt.signal]) : interrupt.signal,
          onUpdate,
          ctx,
        );
        const took = Date.now() - started;
        return took > LONG_BASH_MS ? { ...result, content: [...result.content, { type: "text", text: longBashNote(took) }] } : result;
      } catch (error) {
        const took = Date.now() - started;
        const interrupted = interruptedError(error, interrupt.reason());
        throw took > LONG_BASH_MS && interrupted instanceof Error ? new Error(`${interrupted.message}\n${longBashNote(took)}`) : interrupted;
      } finally {
        interrupts.release(toolCallId);
      }
    },
  });
}
