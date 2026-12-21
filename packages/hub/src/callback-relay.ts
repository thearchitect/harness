// A browser's way back from a sign-in on this machine, passed on by a window on another machine
// (callback_relay; protocol/callback.ts): a GET at the loopback listener the sign-in started — an
// MCP server's sign-in, a provider's login — answered as it answered. Only GET, only loopback: what
// a browser does on a redirect, nothing a paired device could not do through a session already.

import { request } from "node:http";
import { CALLBACK_BODY_LIMIT, type CallbackResponse } from "#protocol/callback.ts";
import { HarnessError } from "#protocol/errors.ts";

export async function relayCallback(host: "127.0.0.1" | "localhost", port: number, target: string): Promise<CallbackResponse> {
  if (!target.startsWith("/")) {
    throw new HarnessError("invalid_record", `a request's path starts with /: got ${JSON.stringify(target.slice(0, 40))}`);
  } else {
    return new Promise((resolve, reject) => {
      // localhost as the loopback address the listener took: the way back names it, the listener binds it
      const outgoing = request({ host: host === "localhost" ? "127.0.0.1" : host, port, path: target, method: "GET", headers: { host: `${host}:${port}` } }, (incoming) => {
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > CALLBACK_BODY_LIMIT) {
            incoming.destroy(new Error(`the answer is over ${CALLBACK_BODY_LIMIT} bytes`));
          } else {
            chunks.push(chunk);
          }
        });
        incoming.on("error", (error) => reject(new HarnessError("internal", `the listener on port ${port} broke off its answer: ${error.message}`)));
        incoming.on("end", () => {
          const type = incoming.headers["content-type"];
          const location = incoming.headers.location;
          resolve({
            status: incoming.statusCode ?? 502,
            headers: { ...(type !== undefined ? { "content-type": type } : {}), ...(location !== undefined ? { location } : {}) },
            body: Buffer.concat(chunks).toString("base64"),
          });
        });
      });
      outgoing.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED") {
          reject(new HarnessError("not_listening", `nothing listens on port ${port} of the hub's machine: the sign-in is over or was never started`));
        } else {
          reject(new HarnessError("internal", `the listener on port ${port}: ${error.message}`));
        }
      });
      outgoing.end();
    });
  }
}
