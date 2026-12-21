import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { HarnessError } from "#protocol/errors.ts";
import { relayCallback } from "./callback-relay.ts";

/** A sign-in's loopback listener: answers with a page or a redirect, records what reached it. */
async function listener(): Promise<{ port: number; seen: IncomingMessage[]; close(): Promise<void> }> {
  const seen: IncomingMessage[] = [];
  const server = createServer((request, response) => {
    seen.push(request);
    if (request.url?.startsWith("/redirect") === true) {
      response.writeHead(302, { location: "https://example.com/done" }).end();
    } else {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-other": "dropped" }).end("<p>Signed in</p>");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

test("the listener's answer comes back as it is: status, content-type, location, body", async () => {
  const server = await listener();
  try {
    const page = await relayCallback("127.0.0.1", server.port, "/callback?code=c&state=s");
    assert.deepEqual(page, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: Buffer.from("<p>Signed in</p>").toString("base64") });
    assert.equal(server.seen[0]?.method, "GET");
    assert.equal(server.seen[0]?.url, "/callback?code=c&state=s");
    assert.equal(server.seen[0]?.headers.host, `127.0.0.1:${server.port}`);
    const redirect = await relayCallback("localhost", server.port, "/redirect");
    assert.deepEqual(redirect, { status: 302, headers: { location: "https://example.com/done" }, body: "" });
    assert.equal(server.seen[1]?.headers.host, `localhost:${server.port}`);
  } finally {
    await server.close();
  }
});

test("nothing listening: not_listening; a target not starting with /: invalid_record", async () => {
  const server = await listener();
  const port = server.port;
  await server.close();
  await assert.rejects(relayCallback("127.0.0.1", port, "/callback"), (error: unknown) => error instanceof HarnessError && error.code === "not_listening");
  await assert.rejects(relayCallback("127.0.0.1", port, "http://elsewhere/"), (error: unknown) => error instanceof HarnessError && error.code === "invalid_record");
});
