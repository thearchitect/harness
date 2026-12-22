// The pi runtime of one harness-agent, built the way pi's own CLI builds it (main.js:
// createAgentSessionServices → createAgentSessionFromServices → createAgentSessionRuntime), without
// pi's CLI arguments: the harness extension and the bundled pi packages come in as factories and
// paths. Every project is trusted: harness has no project trust, its resources always load.

import {
  AgentSessionRuntime,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createCodemodeExtension,
  createMcpExtension,
  SessionManager,
  type CreateAgentSessionRuntimeFactory,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { withReferenced } from "./referenced-instructions.ts";
import { piSettings } from "#store/pi-files.ts";

export type RuntimeOptions = {
  cwd: string;
  /** The library's directory (`~/.harness/agent`): its settings, auth, models, MCP servers. */
  agentDir: string;
  /** Where sessions are kept (`~/.harness/hub/sessions`), each directory's in its own (as pi names them). */
  sessionsDir: string;
  /** Open this session file; a new session in `cwd` otherwise. */
  sessionFile?: string;
  /** A new session's id (the hub's; its tab is there before the agent): pi's own otherwise. */
  sessionId?: string;
  /** Parent session of a new session (a subagent's). */
  parentSession?: string;
  /** In-process extensions: the harness extension and pi's built-in codemode and MCP come first. */
  extensionFactories: ExtensionFactory[];
  /** Extensions loaded from disk: the bundled pi packages. */
  extensionPaths: string[];
  /** Skill files or directories added to discovery. */
  skillPaths: string[];
  /** A link for the operator's browser (an MCP server's sign-in): the clients open it where they run, not the hub. */
  openUrl: (url: string) => void;
  /**
   * Before a session's extensions load (its start, a switch to another): the instruction set its
   * entries name becomes the active one; what went wrong is a warning of the runtime.
   */
  takeSessionInstructions: (entries: readonly { type: string }[]) => string | undefined;
};

export async function createHarnessRuntime(options: RuntimeOptions): Promise<AgentSessionRuntime> {
  const extensionFactories: ExtensionFactory[] = [createCodemodeExtension(), createMcpExtension({ openUrl: options.openUrl }), ...options.extensionFactories];

  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    // the tools' texts, the prompt and the skills are the session's set's: chosen before they load
    const instructionsProblem = options.takeSessionInstructions(sessionManager.getBranch());
    const settingsManager = piSettings(cwd, agentDir);
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      modelRuntimeSignal: AbortSignal.timeout(15_000),
      resourceLoaderOptions: {
        // git's and npm's output when packages install: kept from the agent's streams (its protocol)
        packageCommandOutput: "capture",
        additionalExtensionPaths: options.extensionPaths,
        additionalSkillPaths: options.skillPaths,
        extensionFactories,
        // the instruction files those pi reads reference, after them (referenced-instructions.ts)
        agentsFilesOverride: (base) => ({ agentsFiles: withReferenced(base.agentsFiles, homedir()) }),
      },
    });
    const diagnostics = [
      ...services.diagnostics,
      ...(instructionsProblem !== undefined ? [{ type: "warning" as const, message: instructionsProblem }] : []),
      ...services.resourceLoader.getExtensions().errors.map(({ path, error }) => ({
        type: "error" as const,
        message: `Failed to load extension "${path}": ${error}`,
      })),
    ];
    // codemode joins the default tools; tool_search stays out (its declarations would change the
    // declared set mid-session and miss the provider's prompt cache).
    const created = await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      tools: ["+codemode"],
      excludeTools: ["tool_search"],
    });
    if (created.modelFallbackMessage !== undefined && created.session.model !== undefined) {
      diagnostics.push({ type: "warning", message: created.modelFallbackMessage });
    } else {
      // the session's own model was restored, or there is no model at all (reported by the host)
    }
    return { ...created, services, diagnostics };
  };

  let sessionManager: SessionManager;
  {
    // sessions are the hub's: its sessions directory, per working directory (the library's sessionDir setting is not harness's)
    const sessionDir = cwdSessionsDir(options.sessionsDir, options.cwd);
    if (options.sessionFile !== undefined) {
      sessionManager = SessionManager.open(options.sessionFile, sessionDir);
    } else {
      sessionManager = SessionManager.create(options.cwd, sessionDir, {
        ...(options.sessionId !== undefined ? { id: options.sessionId } : {}),
        ...(options.parentSession !== undefined ? { parentSession: options.parentSession } : {}),
      });
    }
  }

  return createAgentSessionRuntime(createRuntime, { cwd: sessionManager.getCwd(), agentDir: options.agentDir, sessionManager });
}
