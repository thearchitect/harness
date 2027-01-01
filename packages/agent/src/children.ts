// The agent as a client of its hub, for its subagents: frames of a HubConnection travel inside
// `harness_hub` records of the agent's own HAP stream. A child is started with agent_start
// { subagent } (the hub makes this agent its parent; a subagent starts none) and followed in full.

import { HubConnection } from "#client/connection.ts";
import type { SnapshotData } from "#protocol/hap.ts";
import type { HubFrame, HubOp, HubOps, Transport } from "#protocol/hub.ts";
import { Replica, type Revised, type Sequenced } from "#protocol/replica.ts";
import type { ChildAgent, ChildAgents, ChildFollower, ChildLaunch, ChildRecord } from "#extension/host.ts";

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
    this.connection ??= HubConnection.open(this.transport(), { client: "agent" });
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

  /** An operation of this agent's own on its hub (its settings: settings-tools of the extension). */
  async request<K extends HubOp>(op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"]> {
    return (await this.connect()).request(op, args);
  }

  /** A record of this agent's own for another agent of its hub (a session it writes to or starts). */
  async call<T = unknown>(agent: string, record: { type: string; [key: string]: unknown }): Promise<T> {
    return (await this.connect()).call<T>(agent, record);
  }

  async start(launch: ChildLaunch, follower: ChildFollower): Promise<ChildAgent> {
    const connection = await this.connect();
    const { agent } = await connection.request("agent_start", {
      ...(launch.sessionFile !== undefined ? { sessionFile: launch.sessionFile } : { cwd: launch.cwd }),
      background: launch.background,
      subagent: launch.subagent,
    });
    // the child's exit, as the hub tells every client (after its last record): kept for a listener that comes after it
    const exitListeners = new Set<(code: number | null, error: string | undefined) => void>();
    let exited: { code: number | null; error: string | undefined } | undefined;
    const exit = (code: number | null, error: string | undefined): void => {
      if (exited === undefined) {
        exited = { code, error };
        for (const listener of exitListeners) {
          listener(code, error);
        }
      } else {
        // told already
      }
    };
    // the child's stream as its follower keeps it: the snapshot's facts, then exactly the records after it, of its whole values the newer
    const replica = new Replica<ChildRecord & (Sequenced | Revised), SnapshotData>(
      {
        load: (snapshot) => follower.load({ running: snapshot.session.activity !== "idle" || snapshot.interactions.length > 0, messages: snapshot.messages, state: snapshot.state }),
        apply: (record) => follower.record(record),
      },
      // a lost record of a child is a fault, never skipped: its follower is told it ended with why
      (expected, got) => {
        off();
        offExit();
        void connection.request("agent_detach", { agent: agent.id }).catch(() => undefined);
        exit(null, `its records were lost: expected seq ${expected}, got ${got}`);
      },
      (record) => record.type,
    );
    const off = connection.onHap((agentId, record) => {
      if (agentId === agent.id) {
        replica.receive(record as ChildRecord & (Sequenced | Revised));
      } else {
        // another child's record
      }
    });
    const offExit = connection.onEvent((event) => {
      if (event.ev === "agent_exited" && event.agent === agent.id) {
        // a crash says why (the hub read it from the child's stderr)
        exit(event.code, event.crashed !== undefined ? `its agent crashed: ${event.crashed}` : event.error);
      } else {
        // another agent's, or another event
      }
    });
    let snapshot: SnapshotData | undefined;
    try {
      ({ snapshot } = await connection.request("agent_attach", { agent: agent.id, level: "full" }));
    } catch (error) {
      // refused, or its agent gone before it answered (agent_gone): nothing of it stays subscribed
      off();
      offExit();
      throw error;
    }
    if (snapshot === undefined) {
      off();
      offExit();
      throw new Error(`the hub attached subagent ${agent.id} without a snapshot`);
    } else {
      // what the child itself tells, not the hub's summary: its run's state as of the snapshot, the records after it on top
      replica.loaded(snapshot, snapshot.seq, snapshot.rev);
    }
    return {
      agentId: agent.id,
      sessionId: agent.sessionId,
      sessionFile: agent.sessionFile,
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
      prompt: (record) => {
        const { id, answer } = connection.sent(agent.id, { type: "harness_prompt", ...record });
        return { request: id, answer };
      },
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
