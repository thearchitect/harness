// The agent as a client of its hub, for its subagents: frames of a HubConnection travel inside
// `harness_hub` records of the agent's own HAP stream. A child is started with agent_start
// { subagent } (the hub makes this agent its parent; a subagent starts none) and followed in full.

import { HubConnection } from "#client/connection.ts";
import type { HubFrame, Transport } from "#protocol/hub.ts";
import type { ChildAgent, ChildAgents, ChildLaunch, ChildRecord } from "#extension/host.ts";

export class HubChildren implements ChildAgents {
  private readonly write: (frame: unknown) => void;
  private readonly frameListeners = new Set<(frame: HubFrame) => void>();
  private connection: Promise<HubConnection> | undefined;
  /** Frames held until the hub knows this agent (it reads nothing before harness_hello). */
  private held: unknown[] | undefined = [];

  constructor(write: (frame: unknown) => void) {
    this.write = write;
  }

  /** The agent said hello: frames go out from now on. */
  ready(): void {
    const held = this.held ?? [];
    this.held = undefined;
    for (const frame of held) {
      this.write(frame);
    }
  }

  private send(frame: unknown): void {
    if (this.held !== undefined) {
      this.held.push(frame);
    } else {
      this.write(frame);
    }
  }

  /** A frame the hub sent to this agent's connection. */
  receive(frame: unknown): void {
    for (const listener of this.frameListeners) {
      listener(frame as HubFrame);
    }
  }

  private connect(): Promise<HubConnection> {
    this.connection ??= HubConnection.open(this.transport(), "agent");
    return this.connection;
  }

  private transport(): Transport {
    return {
      send: (frame) => this.send(frame),
      onFrame: (listener) => {
        this.frameListeners.add(listener);
        return () => this.frameListeners.delete(listener);
      },
      onClose: () => () => undefined, // the connection lives as long as this agent
      close: () => undefined,
    };
  }

  async start(launch: ChildLaunch): Promise<ChildAgent> {
    const connection = await this.connect();
    const { agent } = await connection.request("agent_start", {
      ...(launch.sessionFile !== undefined ? { sessionFile: launch.sessionFile } : { cwd: launch.cwd }),
      background: launch.background,
      subagent: launch.subagent,
    });
    const listeners = new Set<(record: ChildRecord) => void>();
    // records before anyone listens (the follower subscribes after the start resolves, maybe after a
    // request of its own): kept for the first listener, so nothing of the child's run is lost
    let early: ChildRecord[] | undefined = [];
    const off = connection.onHap((agentId, record) => {
      if (agentId !== agent.id) {
        return; // another child's record
      } else if (early !== undefined) {
        early.push(record as ChildRecord);
      } else {
        for (const listener of listeners) {
          listener(record as ChildRecord);
        }
      }
    });
    // the child's end, as the hub tells every client: kept for a listener that comes after it
    const exitListeners = new Set<(code: number | null, error: string | undefined) => void>();
    let exited: { code: number | null; error: string | undefined } | undefined;
    const offExit = connection.onEvent((event) => {
      if (event.ev === "agent_exited" && event.agent === agent.id && exited === undefined) {
        exited = { code: event.code, error: event.error };
        for (const listener of exitListeners) {
          listener(exited.code, exited.error);
        }
      } else {
        // another agent's, or another event
      }
    });
    const { snapshot } = await connection.request("agent_attach", { agent: agent.id, level: "full" });
    // as the child itself tells it when followed: the hub's summary may not have its end yet (a
    // background subagent that finished just before its caller's session opened again)
    const running = snapshot !== undefined ? snapshot.session.activity !== "idle" || snapshot.interactions.length > 0 : agent.summary.status === "running" || agent.summary.status === "waiting";
    return {
      agentId: agent.id,
      sessionId: agent.sessionId,
      sessionFile: agent.sessionFile,
      running,
      onRecord: (listener) => {
        listeners.add(listener);
        const kept = early ?? [];
        early = undefined;
        for (const record of kept) {
          listener(record);
        }
        return () => listeners.delete(listener);
      },
      onExit: (listener) => {
        exitListeners.add(listener);
        if (exited !== undefined) {
          listener(exited.code, exited.error);
        } else {
          // told when it comes
        }
        return () => exitListeners.delete(listener);
      },
      call: (record) => connection.call(agent.id, record),
      detach: async () => {
        off();
        offExit();
        if (exited === undefined) {
          await connection.request("agent_detach", { agent: agent.id }).catch(() => undefined);
        } else {
          // its agent is gone: the hub follows it no more
        }
      },
      background: async () => {
        await connection.request("agent_background", { agent: agent.id });
      },
      close: async () => {
        off();
        offExit();
        if (exited === undefined) {
          await connection.request("agent_close", { agent: agent.id }).catch(() => undefined);
        } else {
          // closed already: its agent is gone
        }
      },
    };
  }
}
