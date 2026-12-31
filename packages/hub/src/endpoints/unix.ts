// The hub's local endpoint: a unix socket, ~/.harness/run/hub.sock (in a directory only the user can
// enter, which is the whole authorization: whoever reaches the socket is the hub's user).

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { BoundedWriter, streamSink } from "#protocol/bounded-writer.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { layoutOf } from "#protocol/layout.ts";
import { frameKey, type ClientFrame, type HubFrame } from "#protocol/hub.ts";
import type { Connection, Hub } from "../hub.ts";

/** Longest unix socket path the kernel takes (sun_path, with its terminator). */
const MAX_SOCKET_PATH = process.platform === "darwin" ? 103 : 107;

export function socketPath(dataDir: string): string {
  return layoutOf(dataDir).socket;
}

/**
 * A client on the socket: what the hub writes to it waits bounded (bounded-writer.ts) — of a whole
 * value only the latest; past the ceiling of what must arrive, the client is cut off with its
 * reason logged, and comes back by itself (a new connection, new snapshots).
 */
function socketConnection(node: Hub, socket: Socket): Connection {
  const id = randomUUID();
  const writer = new BoundedWriter<HubFrame>(streamSink(socket), {
    encode: encodeRecord,
    keyOf: frameKey,
    onOverrun: (bytes) => {
      node.telemetry.log({ event: "connection_overrun", connection: id, bytes });
      socket.destroy();
    },
  });
  return {
    id,
    send(frame: HubFrame) {
      if (!socket.destroyed) {
        writer.write(frame);
      } else {
        // the client is gone
      }
    },
    close() {
      // after what waits for it (a refusal, then the close)
      void writer.flushed().then(() => socket.end());
    },
  };
}

/** Whether a hub answers on the socket (a leftover file of a dead hub does not). */
export function socketAlive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(path)) {
      resolve(false);
    } else {
      const probe = createConnection(path);
      probe.once("connect", () => {
        probe.end();
        resolve(true);
      });
      probe.once("error", () => resolve(false));
    }
  });
}

export async function listenUnix(node: Hub, path: string): Promise<Server> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) {
    throw new Error(`the socket path ${path} is ${Buffer.byteLength(path)} bytes; unix sockets take at most ${MAX_SOCKET_PATH}: set HARNESS_HOME to a shorter directory`);
  } else if (await socketAlive(path)) {
    throw new Error(`a hub already listens on ${path}`);
  } else {
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    rmSync(path, { force: true });
    const server = createServer((socket) => {
      const connection = socketConnection(node, socket);
      const receive = node.accept(connection);
      const decoder = new LineDecoder();
      socket.on("data", (chunk: Buffer) => {
        for (const line of decoder.push(chunk)) {
          const decoded = decodeRecord(line);
          if (decoded.ok) {
            receive(decoded.record as ClientFrame);
          } else {
            connection.send({ k: "res", id: "", ok: false, error: { code: "invalid_record", message: decoded.error } });
          }
        }
      });
      socket.on("close", () => node.disconnect(connection));
      socket.on("error", () => node.disconnect(connection));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => resolve());
    });
    return server;
  }
}
