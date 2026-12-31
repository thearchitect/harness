// A client's connection to a node: the handshake, operations with answers, node events,
// and the HAP records of attached agents. Transport-neutral and isomorphic: a unix socket, a
// WebSocket and an in-process hub all deliver frames through the same Transport.

import type { ProtocolError } from "#protocol/errors.ts";
import type { HapRecord } from "#protocol/hap.ts";
import type { ClientAnswers, ClientAsk, ClientFrame, HubEvent, HubFrame, HubOp, HubOps, Transport } from "#protocol/hub.ts";
import { PROTOCOL_VERSION } from "#protocol/version.ts";

export type { Transport };

export class RequestError extends Error {
  readonly code: ProtocolError["code"];
  /** The journal's generation now (generation_changed). */
  readonly generation: string | undefined;

  constructor(error: ProtocolError) {
    super(error.message);
    this.code = error.code;
    this.generation = error.generation;
  }
}

export type Welcome = Extract<HubFrame, { k: "welcome" }>;

/** What a client says of itself at hello: what it is, its machine (on the unix socket and over SSH), a device's token, what it can draw. */
export type Hello = Omit<Extract<ClientFrame, { k: "hello" }>, "k" | "protocol">;

/** A channel's frame from the hub (hub.ts). */
export type ChannelFrame = Extract<HubFrame, { k: "chan_open" | "chan" | "chan_end" }>;

type Waiter = { resolve(data: unknown): void; reject(error: Error): void };

/** A HAP call's waiter: the agent it went to, whose exit fails it. */
type HapWaiter = Waiter & { agent: string };

export class HubConnection {
  private readonly transport: Transport;
  private readonly waiters = new Map<string, Waiter>();
  private readonly hapWaiters = new Map<string, HapWaiter>();
  private readonly eventListeners = new Set<(event: HubEvent) => void>();
  private readonly hapListeners = new Set<(agent: string, record: HapRecord) => void>();
  private readonly closeListeners = new Set<(reason: string) => void>();
  private readonly channelListeners = new Set<(frame: ChannelFrame) => void>();
  /** Who answers the hub's asks of this client (its interface settings); none: each is answered that this client keeps none. */
  private asked: (<K extends ClientAsk["op"]>(ask: Extract<ClientAsk, { op: K }>) => Promise<ClientAnswers[K]>) | undefined;
  private counter = 0;
  /** Unique among connections: a request's id is one in the client's, the hub's and the agent's logs. */
  private readonly tag = Math.random().toString(36).slice(2, 8);
  welcome: Welcome | undefined;
  closed = false;
  /** What this connection sends and gets back, for the client's log. */
  trace: ((record: { event: "req" | "res"; req: string; op: string; agent?: string; ms?: number; error?: string }) => void) | undefined;

  private constructor(transport: Transport) {
    this.transport = transport;
    transport.onFrame((frame) => this.receive(frame));
    transport.onClose((reason) => {
      this.closed = true;
      const error = new Error(`connection closed: ${reason}`);
      // closed before the welcome: the handshake fails with why (no hub there, ssh refused)
      this.handshake?.reject(new Error(reason));
      this.handshake = undefined;
      for (const waiter of [...this.waiters.values(), ...this.hapWaiters.values()]) {
        waiter.reject(error);
      }
      this.waiters.clear();
      this.hapWaiters.clear();
      for (const listener of this.closeListeners) {
        listener(reason);
      }
    });
  }

  /** Connects and exchanges hello/welcome; rejects with the hub's reason when refused. */
  static open(transport: Transport, hello: Hello): Promise<HubConnection> {
    const connection = new HubConnection(transport);
    return new Promise((resolve, reject) => {
      connection.handshake = { resolve: () => resolve(connection), reject };
      transport.send({ k: "hello", protocol: PROTOCOL_VERSION, ...hello });
    });
  }

  private handshake: { resolve(): void; reject(error: Error): void } | undefined;

  private receive(frame: HubFrame): void {
    switch (frame.k) {
      case "welcome":
        this.welcome = frame;
        this.handshake?.resolve();
        this.handshake = undefined;
        break;
      case "refused":
        this.handshake?.reject(new RequestError(frame.error));
        this.handshake = undefined;
        break;
      case "res": {
        const waiter = this.waiters.get(frame.id);
        if (waiter !== undefined) {
          this.waiters.delete(frame.id);
          if (frame.ok) {
            waiter.resolve(frame.data);
          } else {
            waiter.reject(new RequestError(frame.error));
          }
        } else {
          // an answer nobody waits for (a protocol error without an id)
        }
        break;
      }
      case "evt":
        for (const listener of this.eventListeners) {
          listener(frame.event);
        }
        if (frame.event.ev === "agent_exited") {
          // told after its whole stream: a call to it still unanswered never will be
          this.failCalls(frame.event.agent);
        } else {
          // no call ends with another event
        }
        break;
      case "hap": {
        const record = frame.rec as { type?: string; id?: unknown; ok?: boolean; success?: boolean; data?: unknown; error?: unknown };
        const key = typeof record.id === "string" ? `${frame.agent}.${record.id}` : undefined;
        const waiter = key !== undefined && (record.type === "harness_response" || record.type === "response") ? this.hapWaiters.get(key) : undefined;
        if (waiter !== undefined && key !== undefined) {
          this.hapWaiters.delete(key);
          if (record.ok === true || record.success === true) {
            waiter.resolve(record.data);
          } else if (record.type === "harness_response") {
            waiter.reject(new RequestError(record.error as ProtocolError));
          } else {
            waiter.reject(new RequestError({ code: "agent_failed", message: String(record.error) }));
          }
        } else {
          for (const listener of this.hapListeners) {
            listener(frame.agent, frame.rec);
          }
        }
        break;
      }
      case "chan_open":
      case "chan":
      case "chan_end":
        for (const listener of this.channelListeners) {
          listener(frame);
        }
        break;
      case "ask": {
        const answer = this.asked !== undefined ? this.asked(frame.ask) : Promise.reject(new Error("this client keeps no interface settings"));
        answer.then(
          (data) => this.transport.send({ k: "answer", id: frame.id, ok: true, data }),
          (error: unknown) => this.transport.send({ k: "answer", id: frame.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
        );
        break;
      }
      default:
        break; // a frame of a newer protocol: ignored
    }
  }

  /** Who answers the hub's asks of this client from now on. */
  answerAsks(answer: <K extends ClientAsk["op"]>(ask: Extract<ClientAsk, { op: K }>) => Promise<ClientAnswers[K]>): void {
    this.asked = answer;
  }

  /** The frames of channels: one the hub asks this client to open (chan_open), messages, ends. */
  onChannel(listener: (frame: ChannelFrame) => void): () => void {
    this.channelListeners.add(listener);
    return () => this.channelListeners.delete(listener);
  }

  /** A message of a channel, or its end on this client's side. */
  sendChannel(frame: Extract<ClientFrame, { k: "chan" | "chan_end" }>): void {
    this.transport.send(frame);
  }

  request<K extends HubOp>(op: K, args: HubOps[K]["args"]): Promise<HubOps[K]["result"]> {
    this.counter += 1;
    const id = `${this.tag}-r${this.counter}`;
    return this.traced(id, op, undefined, (resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.transport.send({ k: "req", id, op, args });
    }) as Promise<HubOps[K]["result"]>;
  }

  /** Sends a HAP request or pi command to an agent and waits for its answer. */
  call<T = unknown>(agent: string, record: { type: string; [key: string]: unknown }): Promise<T> {
    this.counter += 1;
    const id = `${this.tag}-h${this.counter}`;
    return this.traced(id, record.type, agent, (resolve, reject) => {
      this.hapWaiters.set(`${agent}.${id}`, { agent, resolve, reject });
      this.transport.send({ k: "hap", agent, rec: { ...record, id } as HapRecord });
    }) as Promise<T>;
  }

  /** Fails every call to an agent that exited without answering it. */
  private failCalls(agent: string): void {
    for (const [key, waiter] of this.hapWaiters) {
      if (waiter.agent === agent) {
        this.hapWaiters.delete(key);
        waiter.reject(new RequestError({ code: "agent_failed", message: `agent ${agent} exited before it answered` }));
      } else {
        // a call to another agent: still waiting for its answer
      }
    }
  }

  /** A request with its trace: sent, then answered (how long, and why not). */
  private traced(id: string, op: string, agent: string | undefined, send: (resolve: (data: unknown) => void, reject: (error: Error) => void) => void): Promise<unknown> {
    const started = Date.now();
    const where = agent !== undefined ? { agent } : {};
    this.trace?.({ event: "req", req: id, op, ...where });
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error("connection closed")); // nobody would answer it
        return;
      } else {
        // sent below
      }
      send(
        (data) => {
          this.trace?.({ event: "res", req: id, op, ...where, ms: Date.now() - started });
          resolve(data);
        },
        (error) => {
          this.trace?.({ event: "res", req: id, op, ...where, ms: Date.now() - started, error: error.message });
          reject(error);
        },
      );
    });
  }

  /** Sends a record that has no answer. */
  tell(agent: string, record: { type: string; [key: string]: unknown }): void {
    this.transport.send({ k: "hap", agent, rec: record as HapRecord });
  }

  onEvent(listener: (event: HubEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onHap(listener: (agent: string, record: HapRecord) => void): () => void {
    this.hapListeners.add(listener);
    return () => this.hapListeners.delete(listener);
  }

  onClose(listener: (reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    this.transport.close();
  }
}
