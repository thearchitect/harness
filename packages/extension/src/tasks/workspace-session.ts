// A session of the workspace an agent starts (task_start { session: { subagent: false } }): as if
// the operator had opened it — by the operations a window uses, through the agent's own hub
// connection: a new session's id in its folder, its agent (the hub's defaults of new sessions, the
// model named over them), its name, its first message marked with the session that wrote it, and
// its tab at the end of the first block, where "+ new" puts one. It is no task: nothing follows it.

import type { SentFrom } from "#protocol/entry-types.ts";
import type { RunMode } from "#protocol/state.ts";
import type { HubRequests } from "../host.ts";

export type WorkspaceSessionStart = {
  /** Absolute: its folder. */
  cwd: string;
  name: string;
  prompt: string;
  mode: RunMode;
  /** A model reference over the defaults of new sessions; undefined: the defaults'. */
  model?: string;
  /** The session that starts it (the hub sets its id). */
  from: SentFrom;
  /** The machine the operator writes from, as this session knows it. */
  machine?: string;
};

export type WorkspaceSession = { id: string; name: string; cwd: string };

export async function startWorkspaceSession(hub: HubRequests, start: WorkspaceSessionStart): Promise<WorkspaceSession> {
  const { sessionId, cwd } = await hub.request("session_new", { cwd: start.cwd });
  const { agent } = await hub.request("agent_start", { cwd, sessionId });
  if (agent.sessionFile === undefined) {
    throw new Error(`the hub started session ${sessionId} without its file`);
  } else {
    if (start.model !== undefined) {
      await hub.call(agent.id, { type: "harness_set", model: start.model });
    } else {
      // the defaults of new sessions
    }
    await hub.call(agent.id, { type: "set_session_name", name: start.name });
    await hub.call(agent.id, { type: "harness_prompt", text: start.prompt, mode: start.mode, from: start.from, ...(start.machine !== undefined ? { machine: start.machine } : {}) });
    // where "+ new" puts a tab: the end of the first block
    await hub.request("workspace_change", { changes: [{ kind: "open", tab: { sessionId, sessionFile: agent.sessionFile, cwd } }] });
    return { id: sessionId, name: start.name, cwd };
  }
}
